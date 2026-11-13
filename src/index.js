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

    if (!CONFIG.apiKey) {
        throw new Error("OPENAI_API_KEY is missing.");
    }

    const configArgument = process.argv[2];

    if (!configArgument || configArgument.startsWith("--")) {
        throw new Error(
            "Usage: node src/index.js <series.json> " +
            "[--plan-only] [--use-existing-plan] [--rerender N]"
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

    for (const field of [
        "characterSheet",
        "locationSheet",
        "briefFile"
    ]) {
        if (!seriesConfig[field]) {
            throw new Error(`Missing configuration field: ${field}`);
        }
    }

    if (
        seriesConfig.usePreviousImage !== undefined &&
        typeof seriesConfig.usePreviousImage !== "boolean"
    ) {
        throw new Error(
            "usePreviousImage must be true or false."
        );
    }

    const args = process.argv.slice(3);

    const planOnly = args.includes("--plan-only");
    const useExistingPlan = args.includes("--use-existing-plan");

// Parse --rerender N,N,N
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

        // Reject duplicates.
        if (new Set(rerenderNumbers).size !== rerenderNumbers.length) {
            throw new Error(
                "--rerender contains duplicate image numbers."
            );
        }

        // Always process in ascending order.
        rerenderNumbers.sort((a, b) => a - b);
    }

    if (planOnly && useExistingPlan) {
        throw new Error(
            "--plan-only and --use-existing-plan cannot be combined."
        );
    }

    if (planOnly && rerenderNumbers !== null) {
        throw new Error(
            "--plan-only and --rerender cannot be combined."
        );
    }

    if (useExistingPlan && rerenderNumbers !== null) {
        throw new Error(
            "--use-existing-plan is implicit with --rerender."
        );
    }

    const client = new OpenAI({
        apiKey: CONFIG.apiKey
    });

    const planPath = path.join(
        seriesDir,
        CONFIG.planFile
    );

    let plan;

    // Rerendering always uses the existing plan.
    if (useExistingPlan || rerenderNumbers !== null) {

        if (!fs.existsSync(planPath)) {
            throw new Error(
                `Existing plan not found: ${planPath}`
            );
        }

        plan = JSON.parse(
            fs.readFileSync(planPath, "utf8")
        );

        console.log("Using existing photographic plan.");

    } else {

        plan = await createSeriesPlan(
            client,
            seriesDir,
            seriesConfig
        );
    }

    // Planning-only mode.
    if (planOnly) {
        console.log("\nPlan-only mode: no images generated.");
        console.log(`Review your plan in: ${planPath}`);
        return;
    }

// Regenerate selected photographs.
    if (rerenderNumbers !== null) {

        for (const imageNumber of rerenderNumbers) {
            await rerenderSingleImage(
                client,
                seriesDir,
                plan,
                seriesConfig,
                imageNumber
            );
        }

        return;
    }

    // Normal full-series generation.
    await generateSeries(
        client,
        seriesDir,
        plan,
        seriesConfig,
        useExistingPlan
    );
}

main().catch(error => {
    console.error("\nERROR:", error);
    process.exitCode = 1;
});
