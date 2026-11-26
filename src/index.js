import OpenAI from "openai";
import fs from "node:fs";
import path from "node:path";

import { CONFIG } from "./config.js";
import { createSeriesPlan } from "./planner.js";
import {
    generateSeries,
    rerenderSingleImage
} from "./generator.js";

async function main() {
    const configArgument = process.argv[2];

    if (!configArgument || configArgument.startsWith("--")) {
        throw new Error(
            "Usage: node src/index.js <series.json> " +
            "[--plan-only] [--use-existing-plan] [--rerender N] [--reference IMAGE]"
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

    for (const field of ["locationSheet", "briefFile"]) {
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

    if (
        seriesConfig.usePreviousImage !== undefined &&
        typeof seriesConfig.usePreviousImage !== "boolean"
    ) {
        throw new Error("usePreviousImage must be true or false.");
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

    const referenceIndex = args.indexOf("--reference");
    let referenceImage = null;
    if (referenceIndex !== -1) {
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

    if (planOnly && rerenderNumbers !== null) {
        throw new Error("--plan-only and --rerender cannot be combined.");
    }

    if (useExistingPlan && rerenderNumbers !== null) {
        throw new Error("--use-existing-plan is implicit with --rerender.");
    }

    console.log(`Planner API provider: ${CONFIG.plannerApi}`);
    console.log(`Image API provider: ${CONFIG.imageApi}`);

    const planPath = path.join(seriesDir, CONFIG.planFile);
    let plan;

    // Rerendering always uses the existing plan.
    if (useExistingPlan || rerenderNumbers !== null) {
        if (!fs.existsSync(planPath)) {
            throw new Error(`Existing plan not found: ${planPath}`);
        }

        plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
        console.log("Using existing photographic plan.");
    } else {
        if (CONFIG.plannerApi === "grok" && !CONFIG.grokApiKey) {
            throw new Error("GROK_API_KEY is missing (required by PLANNER_API=grok).");
        }
        if (CONFIG.plannerApi === "openai" && !CONFIG.apiKey) {
            throw new Error("OPENAI_API_KEY is missing (required by PLANNER_API=openai).");
        }

        const plannerClient = CONFIG.plannerApi === "grok"
            ? new OpenAI({
                apiKey: CONFIG.grokApiKey,
                baseURL: CONFIG.grokApiBaseUrl,
                timeout: 900_000
            })
            : new OpenAI({ apiKey: CONFIG.apiKey });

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

    if (CONFIG.imageApi === "grok" && !CONFIG.grokApiKey) {
        throw new Error("GROK_API_KEY is missing (required by IMAGE_API=grok).");
    }
    if (CONFIG.imageApi === "byteplus" && !CONFIG.byteplusApiKey) {
        throw new Error("BYTEPLUS_API_KEY is missing (required by IMAGE_API=byteplus).");
    }
    if (
        (CONFIG.imageApi === "openai" || CONFIG.moderationFallback === "openai") &&
        !CONFIG.apiKey
    ) {
        throw new Error("OPENAI_API_KEY is missing (required by the OpenAI image provider or moderation fallback).");
    }
    if (CONFIG.moderationFallback === "grok" && !CONFIG.grokApiKey) {
        throw new Error("GROK_API_KEY is missing (required by MODERATION_FALLBACK=grok).");
    }
    if (CONFIG.moderationFallback === "byteplus" && !CONFIG.byteplusApiKey) {
        throw new Error("BYTEPLUS_API_KEY is missing (required by MODERATION_FALLBACK=byteplus).");
    }

    const imageClient = CONFIG.imageApi === "openai" || CONFIG.moderationFallback === "openai"
        ? new OpenAI({ apiKey: CONFIG.apiKey })
        : null;

    if (rerenderNumbers !== null) {
        for (const imageNumber of rerenderNumbers) {
            await rerenderSingleImage(
                imageClient,
                seriesDir,
                plan,
                seriesConfig,
                imageNumber,
                referenceImage
            );
        }

        return;
    }

    await generateSeries(
        imageClient,
        seriesDir,
        plan,
        seriesConfig,
        useExistingPlan,
        referenceImage
    );
}

main().catch(error => {
    console.error("\nERROR:", error);
    process.exitCode = 1;
});
