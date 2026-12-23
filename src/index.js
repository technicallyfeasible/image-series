import OpenAI from "openai";
import fs from "node:fs";
import path from "node:path";

import { CONFIG } from "./config.js";
import { createSeriesPlan } from "./planner.js";
import {
    generateSeries,
    rerenderSingleImage,
    animateSingleImage,
    editImageWithProvider,
    editAllImagesInFolder
} from "./generator.js";
import { formatDuration, formatDurationStatistics } from "./utils.js";
import { printCostSummary } from "./costs.js";

function parseEditOptions(args) {
    const options = {};
    for (let index = 0; index < args.length; index++) {
        const argument = args[index];
        let name;
        let value;

        if (argument.startsWith("--api=")) {
            name = "api";
            value = argument.slice("--api=".length);
        } else if (["--edit", "--edit-all", "--api", "--prompt"].includes(argument)) {
            name = argument.slice(2);
            value = args[++index];
            if (!value || value.startsWith("--")) {
                throw new Error(`${argument} requires a value.`);
            }
        } else {
            throw new Error(`Unknown option for --edit mode: ${argument}`);
        }

        if (options[name] !== undefined) {
            throw new Error(`Duplicate option: --${name}.`);
        }
        options[name] = value;
    }

    if (options.edit && options["edit-all"]) {
        throw new Error("Use either --edit or --edit-all, not both.");
    }
    if (!options.edit && !options["edit-all"]) {
        throw new Error("Usage: node src/index.js --edit <image> | --edit-all <folder> --api=<openai|grok|byteplus> --prompt <text>");
    }
    if (!options.api) throw new Error("--edit and --edit-all require --api=openai, --api=grok, or --api=byteplus.");
    if (!["openai", "grok", "byteplus"].includes(options.api.toLowerCase())) {
        throw new Error(`Invalid --api value: ${options.api}. Supported values: openai, grok, byteplus.`);
    }
    if (!options.prompt?.trim()) throw new Error("--edit and --edit-all require a non-empty --prompt.");

    return {
        imageFile: options.edit,
        imageFolder: options["edit-all"],
        provider: options.api.toLowerCase(),
        prompt: options.prompt
    };
}

async function runEditMode(args) {
    const { imageFile, imageFolder, provider, prompt } = parseEditOptions(args);
    if (provider === "openai" && !CONFIG.apiKey) {
        throw new Error("OPENAI_API_KEY is missing (required by --api=openai).");
    }
    if (provider === "grok" && !CONFIG.grokApiKey) {
        throw new Error("GROK_API_KEY is missing (required by --api=grok).");
    }
    if (provider === "byteplus" && !CONFIG.byteplusApiKey) {
        throw new Error("BYTEPLUS_API_KEY is missing (required by --api=byteplus).");
    }

    const imageClient = provider === "openai"
        ? new OpenAI({ apiKey: CONFIG.apiKey })
        : null;
    if (imageFolder) {
        await editAllImagesInFolder(imageClient, imageFolder, prompt, provider);
    } else {
        const editStartedAt = Date.now();
        await editImageWithProvider(imageClient, imageFile, prompt, provider);
        console.log(formatDurationStatistics("Image editing", [Date.now() - editStartedAt]));
    }
}

async function main() {
    if (process.argv[2] === "--edit" || process.argv[2] === "--edit-all") {
        await runEditMode(process.argv.slice(2));
        return;
    }

    const configArgument = process.argv[2];

    if (!configArgument || configArgument.startsWith("--")) {
        throw new Error(
            "Usage: node src/index.js <series.json> " +
            "[--plan-only] [--use-existing-plan] [--rerender N] [--animate N] [--prompt TEXT] [--duration SECONDS] [--reference IMAGE]\n" +
            "       node src/index.js --edit <image> --api=<openai|grok|byteplus> --prompt <text>\n" +
            "       node src/index.js --edit-all <folder> --api=<openai|grok|byteplus> --prompt <text>"
        );
    }

    const configFile = path.resolve(configArgument);

    if (!fs.existsSync(configFile)) {
        throw new Error(`Configuration not found: ${configFile}`);
    }

    const seriesDir = path.dirname(configFile);
    const seriesConfig = JSON.parse(
        fs.readFileSync(configFile, "utf8")
    );

    for (const field of ["briefFile"]) {
        if (!seriesConfig[field]) {
            throw new Error(`Missing configuration field: ${field}`);
        }
    }

    if ("characterSheet" in seriesConfig) {
        throw new Error("characterSheet is no longer supported; use characters: [{ name, characterSheet, description }].");
    }
    if (!Array.isArray(seriesConfig.characters) || seriesConfig.characters.length === 0) {
        throw new Error("Missing configuration field: characters (a non-empty array).");
    }
    if (!Array.isArray(seriesConfig.locations) || seriesConfig.locations.length === 0) {
        throw new Error("Missing configuration field: locations (a non-empty array).");
    }
    if ("locationSheet" in seriesConfig) {
        throw new Error("locationSheet is no longer supported; use locations: [{ name, locationSheet, description }].");
    }
    const locationNames = new Set();
    for (const location of seriesConfig.locations) {
        if (!location.name?.trim() || !location.description?.trim() || !location.locationSheet) {
            throw new Error("Each location needs name, locationSheet, and description.");
        }
        if (
            location.hasLabeledViews !== undefined &&
            typeof location.hasLabeledViews !== "boolean"
        ) {
            throw new Error(`locations.${location.name}.hasLabeledViews must be true or false.`);
        }
        const normalizedName = location.name.trim();
        if (locationNames.has(normalizedName)) {
            throw new Error("Location names must be unique.");
        }
        locationNames.add(normalizedName);
    }

    if (
        seriesConfig.usePreviousImage !== undefined &&
        typeof seriesConfig.usePreviousImage !== "boolean"
    ) {
        throw new Error("usePreviousImage must be true or false.");
    }

    const orientationChangeBehaviors = ["skip", "include_with_prompt", "include"];
    if (
        seriesConfig.orientationChangeBehavior !== undefined &&
        !orientationChangeBehaviors.includes(seriesConfig.orientationChangeBehavior)
    ) {
        throw new Error(
            `orientationChangeBehavior must be one of: ${orientationChangeBehaviors.join(", ")}.`
        );
    }

    const args = process.argv.slice(3);
    const planOnly = args.includes("--plan-only");
    const useExistingPlan = args.includes("--use-existing-plan");

    // Parse --rerender N,N,N.
    const rerenderIndex = args.indexOf("--rerender");
    let rerenderNumbers = null;

    if (rerenderIndex !== -1) {
        const value = args[rerenderIndex + 1];

        if (!value || value.startsWith("--")) {
            throw new Error(
                "--rerender requires one or more comma-separated image numbers."
            );
        }

        rerenderNumbers = value.split(",").map(item => {
            const number = Number(item.trim());

            if (!Number.isInteger(number) || number < 1) {
                throw new Error(
                    `Invalid image number in --rerender: ${item}`
                );
            }

            return number;
        });

        if (new Set(rerenderNumbers).size !== rerenderNumbers.length) {
            throw new Error("--rerender contains duplicate image numbers.");
        }

        rerenderNumbers.sort((a, b) => a - b);
    }

    const animateIndex = args.indexOf("--animate");
    let animateNumbers = null;
    if (animateIndex !== -1) {
        const value = args[animateIndex + 1];
        if (!value || value.startsWith("--")) {
            throw new Error("--animate requires one or more comma-separated image numbers.");
        }
        animateNumbers = value.split(",").map(item => {
            const number = Number(item.trim());
            if (!Number.isInteger(number) || number < 1) {
                throw new Error(`Invalid image number in --animate: ${item}`);
            }
            return number;
        });
        if (new Set(animateNumbers).size !== animateNumbers.length) {
            throw new Error("--animate contains duplicate image numbers.");
        }
        animateNumbers.sort((a, b) => a - b);
    }

    const promptIndex = args.indexOf("--prompt");
    let animationPrompt = "";
    if (promptIndex !== -1) {
        animationPrompt = args[promptIndex + 1];
        if (!animationPrompt || animationPrompt.startsWith("--") || !animationPrompt.trim()) {
            throw new Error("--prompt requires non-empty additional animation direction.");
        }
    }
    if (animationPrompt && animateNumbers === null) {
        throw new Error("--prompt is only supported with --animate.");
    }

    const durationIndex = args.indexOf("--duration");
    let animationDuration = null;
    if (durationIndex !== -1) {
        const value = args[durationIndex + 1];
        const duration = Number(value);
        if (!value || value.startsWith("--") || !Number.isInteger(duration) || duration < 1 || duration > 15) {
            throw new Error("--duration requires an integer number of seconds from 1 to 15.");
        }
        if (animateNumbers === null) {
            throw new Error("--duration is only supported with --animate.");
        }
        animationDuration = duration;
    }
    if (rerenderNumbers !== null && animateNumbers !== null) {
        throw new Error("Use either --rerender or --animate, not both.");
    }

    const referenceIndex = args.indexOf("--reference");
    let referenceImage = null;
    if (referenceIndex !== -1) {
        if (animateNumbers !== null) {
            throw new Error("--reference is not used with --animate; animation uses each selected image as its starting frame.");
        }
        const value = args[referenceIndex + 1];
        if (!value || value.startsWith("--")) {
            throw new Error("--reference requires a path to an image file.");
        }
        const workingDirectoryPath = path.resolve(value);
        const seriesDirectoryPath = path.resolve(seriesDir, value);
        referenceImage = fs.existsSync(workingDirectoryPath)
            ? workingDirectoryPath
            : seriesDirectoryPath;
        if (!fs.existsSync(referenceImage) || !fs.statSync(referenceImage).isFile()) {
            throw new Error(
                `Reference image not found: checked ${workingDirectoryPath} and ${seriesDirectoryPath}`
            );
        }
        if (!/[.]((png)|(jpe?g)|(webp))$/i.test(referenceImage)) {
            throw new Error("--reference must point to a PNG, JPG/JPEG, or WebP image.");
        }
    }

    if (planOnly && useExistingPlan) {
        throw new Error(
            "--plan-only and --use-existing-plan cannot be combined."
        );
    }

    if (planOnly && (rerenderNumbers !== null || animateNumbers !== null)) {
        throw new Error("--plan-only cannot be combined with --rerender or --animate.");
    }

    if (useExistingPlan && (rerenderNumbers !== null || animateNumbers !== null)) {
        throw new Error("--use-existing-plan is implicit with --rerender or --animate.");
    }

    console.log(`Planner API provider: ${CONFIG.plannerApi}`);
    console.log(`Image API provider: ${CONFIG.imageApi}`);

    const planPath = path.join(seriesDir, CONFIG.planFile);
    let plan;

    // Rerendering and animation always use the existing plan.
    if (useExistingPlan || rerenderNumbers !== null || animateNumbers !== null) {
        if (!fs.existsSync(planPath)) {
            throw new Error(`Existing plan not found: ${planPath}`);
        }

        plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
        console.log("Using existing photographic plan.");
    } else {
        const plannerClient = fs.existsSync(planPath)
            ? null
            : (() => {
                if (CONFIG.plannerApi === "grok" && !CONFIG.grokApiKey) {
                    throw new Error("GROK_API_KEY is missing (required by PLANNER_API=grok).");
                }
                if (CONFIG.plannerApi === "openai" && !CONFIG.apiKey) {
                    throw new Error("OPENAI_API_KEY is missing (required by PLANNER_API=openai).");
                }

                return CONFIG.plannerApi === "grok"
                    ? new OpenAI({
                        apiKey: CONFIG.grokApiKey,
                        baseURL: CONFIG.grokApiBaseUrl,
                        timeout: 900_000
                    })
                    : new OpenAI({
                        apiKey: CONFIG.apiKey,
                        // Large structured outlines can take several minutes.
                        // Match the Grok planner's 15-minute request budget.
                        timeout: 900_000
                    });
            })();

        plan = await createSeriesPlan(
            plannerClient,
            seriesDir,
            seriesConfig
        );
    }

    if (planOnly) {
        console.log("\nPlan-only mode: no images generated.");
        console.log(`Review your plan in: ${planPath}`);
        return;
    }

    if (CONFIG.qualityGateEnabled && !CONFIG.qualityGateModel.trim()) {
        throw new Error("QUALITY_GATE_MODEL is required when QUALITY_GATE_ENABLED=true.");
    }

    if (animateNumbers === null && CONFIG.imageApi === "grok" && !CONFIG.grokApiKey) {
        throw new Error("GROK_API_KEY is missing (required by IMAGE_API=grok).");
    }
    if (animateNumbers === null && CONFIG.imageApi === "byteplus" && !CONFIG.byteplusApiKey) {
        throw new Error("BYTEPLUS_API_KEY is missing (required by IMAGE_API=byteplus).");
    }
    if (
        animateNumbers === null &&
        (CONFIG.imageApi === "openai" || CONFIG.moderationFallback === "openai") &&
        !CONFIG.apiKey
    ) {
        throw new Error("OPENAI_API_KEY is missing (required by the OpenAI image provider or moderation fallback).");
    }
    if (animateNumbers === null && CONFIG.moderationFallback === "grok" && !CONFIG.grokApiKey) {
        throw new Error("GROK_API_KEY is missing (required by MODERATION_FALLBACK=grok).");
    }
    if (animateNumbers === null && CONFIG.moderationFallback === "byteplus" && !CONFIG.byteplusApiKey) {
        throw new Error("BYTEPLUS_API_KEY is missing (required by MODERATION_FALLBACK=byteplus).");
    }

    if (animateNumbers === null && CONFIG.qualityGateEnabled) {
        const keyByProvider = {
            openai: CONFIG.apiKey,
            grok: CONFIG.grokApiKey,
            byteplus: CONFIG.byteplusApiKey
        };
        const keyNameByProvider = {
            openai: "OPENAI_API_KEY",
            grok: "GROK_API_KEY",
            byteplus: "BYTEPLUS_API_KEY"
        };
        if (!keyByProvider[CONFIG.qualityGateApi]) {
            throw new Error(`${keyNameByProvider[CONFIG.qualityGateApi]} is missing (required by QUALITY_GATE_API=${CONFIG.qualityGateApi}).`);
        }
    }

    const imageClient = animateNumbers === null &&
        (CONFIG.imageApi === "openai" || CONFIG.moderationFallback === "openai")
        ? new OpenAI({ apiKey: CONFIG.apiKey })
        : null;

    const qualityClient = animateNumbers === null && CONFIG.qualityGateEnabled
        ? new OpenAI({
            apiKey: CONFIG.qualityGateApi === "openai"
                ? CONFIG.apiKey
                : CONFIG.qualityGateApi === "grok"
                    ? CONFIG.grokApiKey
                    : CONFIG.byteplusApiKey,
            ...(CONFIG.qualityGateApi === "grok" && {
                baseURL: CONFIG.grokApiBaseUrl
            }),
            ...(CONFIG.qualityGateApi === "byteplus" && {
                baseURL: CONFIG.byteplusEndpoint.replace(/\/images\/generations\/?$/, "")
            })
        })
        : null;

    if (rerenderNumbers !== null) {
        const rerenderDurations = [];
        const rerenderBatchStartedAt = Date.now();
        for (const imageNumber of rerenderNumbers) {
            const result = await rerenderSingleImage(
                imageClient,
                qualityClient,
                seriesDir,
                plan,
                seriesConfig,
                imageNumber,
                referenceImage
            );
            if (result.generated) rerenderDurations.push(result.durationMs);
        }

        console.log(`Rerender batch time: ${formatDuration(Date.now() - rerenderBatchStartedAt)}.`);
        console.log(formatDurationStatistics("Image rerendering", rerenderDurations));

        return;
    }

    if (animateNumbers !== null) {
        if (CONFIG.videoApi === "grok" && !CONFIG.grokApiKey) {
            throw new Error("GROK_API_KEY is missing (required by VIDEO_API=grok).");
        }
        const animationDurations = [];
        const batchStartedAt = Date.now();
        for (const imageNumber of animateNumbers) {
            const result = await animateSingleImage(
                seriesDir,
                plan,
                seriesConfig,
                imageNumber,
                animationPrompt,
                animationDuration
            );
            animationDurations.push(result.durationMs);
        }
        console.log(`Animation batch time: ${formatDuration(Date.now() - batchStartedAt)}.`);
        console.log(formatDurationStatistics("Video animation", animationDurations, "videos"));
        return;
    }

    await generateSeries(
        imageClient,
        qualityClient,
        seriesDir,
        plan,
        seriesConfig,
        useExistingPlan,
        referenceImage
    );
}

main().then(() => {
    printCostSummary();
}).catch(error => {
    printCostSummary();
    console.error("\nERROR:", error);
    process.exitCode = 1;
});
