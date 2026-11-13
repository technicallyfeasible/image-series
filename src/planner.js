
import path from "node:path";

import { CONFIG } from "./config.js";
import {
    readText,
    readImageDataUrl,
    saveJson
} from "./utils.js";

const PLAN_SCHEMA = {
    type: "object",
    properties: {
        series_title: {
            type: "string"
        },
        image_count: {
            type: "integer"
        },
        images: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    number: {
                        type: "integer"
                    },
                    scene: {
                        type: "string"
                    },
                    action: {
                        type: "string"
                    },
                    orientation: {
                        type: "string",
                        enum: ["portrait", "landscape"]
                    },
                    prompt: {
                        type: "string"
                    }
                },
                required: [
                    "number",
                    "scene",
                    "action",
                    "orientation",
                    "prompt"
                ],
                additionalProperties: false
            }
        }
    },
    required: [
        "series_title",
        "image_count",
        "images"
    ],
    additionalProperties: false
};

export async function createSeriesPlan(client, seriesDir, seriesConfig) {

    console.log("\nPlanning photographic series...");

    const basePrompt = readText(CONFIG.basePromptFile);

    const briefFile = path.resolve(
        seriesDir,
        seriesConfig.briefFile
    );

    const characterFile = path.resolve(
        seriesDir,
        seriesConfig.characterSheet
    );

    const locationFile = path.resolve(
        seriesDir,
        seriesConfig.locationSheet
    );

    const brief = readText(briefFile);

    const character = readImageDataUrl(characterFile);
    const location = readImageDataUrl(locationFile);

    const response = await client.responses.create({
        model: CONFIG.plannerModel,

        input: [
            {
                role: "user",
                content: [
                    {
                        type: "input_text",
                        text: `${basePrompt}\n\nCREATIVE BRIEF:\n${brief}`
                    },
                    {
                        type: "input_text",
                        text: "CHARACTER REFERENCE SHEET:"
                    },
                    {
                        type: "input_image",
                        image_url: character,
                        detail: "high"
                    },
                    {
                        type: "input_text",
                        text: "LOCATION REFERENCE SHEET:"
                    },
                    {
                        type: "input_image",
                        image_url: location,
                        detail: "high"
                    }
                ]
            }
        ],

        text: {
            format: {
                type: "json_schema",
                name: "photo_series",
                strict: true,
                schema: PLAN_SCHEMA
            }
        }
    });

    const plan = JSON.parse(response.output_text);

    // Validate the generated plan.
    if (
        !Array.isArray(plan.images) ||
        plan.images.length === 0
    ) {
        throw new Error("Invalid plan: no images.");
    }

    if (plan.image_count !== plan.images.length) {
        throw new Error("Image count mismatch.");
    }

    plan.images.forEach((image, index) => {
        if (image.number !== index + 1) {
            throw new Error("Invalid image numbering.");
        }

        if (!["portrait", "landscape"].includes(image.orientation)) {
            throw new Error(`Invalid orientation: ${image.orientation}`);
        }

        if (!image.prompt.trim()) {
            throw new Error(`Empty prompt for image ${image.number}`);
        }
    });

    const planPath = path.join(seriesDir, CONFIG.planFile);

    saveJson(planPath, plan);

    console.log(`Created plan with ${plan.images.length} images.`);
    console.log(`Saved to ${planPath}`);

    return plan;
}
