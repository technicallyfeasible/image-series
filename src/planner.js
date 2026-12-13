import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CONFIG } from "./config.js";
import * as openaiApi from "./openai.js";
import * as grokApi from "./grok.js";
import {
    readText,
    readImageDataUrl,
    saveJson,
    formatDuration
} from "./utils.js";

const PROMPT_BATCH_SIZE = 10;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROMPTS_DIR = path.resolve(MODULE_DIR, "../prompts");
const OUTLINE_PROMPT_FILE = path.join(
    PROMPTS_DIR,
    "series-outline-prompt.md"
);
const BATCH_PROMPT_FILE = path.join(
    PROMPTS_DIR,
    "prompt-batch-prompt.md"
);
const LOCATION_VIEWS_PROMPT_FILE = path.join(
    PROMPTS_DIR,
    "location-views-prompt.md"
);
const LOCATION_NO_VIEWS_PROMPT_FILE = path.join(
    PROMPTS_DIR,
    "location-no-views-prompt.md"
);

const OUTLINE_SCHEMA = {
    type: "object",
    properties: {
        series_title: { type: "string" },
        image_count: { type: "integer", minimum: 1 },
        series_description: {
            type: "object",
            properties: {
                character: { type: "string" },
                location: { type: "string" },
                visual_style: { type: "string" },
                continuity_rules: { type: "string" }
            },
            required: [
                "character",
                "location",
                "visual_style",
                "continuity_rules"
            ],
            additionalProperties: false
        },
        images: {
            type: "array",
            minItems: 1,
            items: {
                type: "object",
                properties: {
                    number: { type: "integer" },
                    subjects: { type: "array", minItems: 1, items: { type: "string" } },
                    location: { type: "string" },
                    scene: { type: "string" },
                    action: { type: "string" },
                    orientation: {
                        type: "string",
                        enum: ["portrait", "landscape"]
                    },
                    location_view: { type: "string" },
                    camera_position: { type: "string" },
                    framing: { type: "string" },
                    state_before: { type: "string" },
                    state_after: { type: "string" },
                    lighting: { type: "string" }
                },
                required: [
                    "number",
                    "subjects",
                    "location",
                    "scene",
                    "action",
                    "orientation",
                    "location_view",
                    "camera_position",
                    "framing",
                    "state_before",
                    "state_after",
                    "lighting"
                ],
                additionalProperties: false
            }
        }
    },
    required: [
        "series_title",
        "image_count",
        "series_description",
        "images"
    ],
    additionalProperties: false
};

const BATCH_SCHEMA = {
    type: "object",
    properties: {
        prompts: {
            type: "array",
            minItems: 1,
            items: {
                type: "object",
                properties: {
                    number: { type: "integer" },
                    scene_prompt: { type: "string" },
                    continuity_hint: { type: "string" }
                },
                required: ["number", "scene_prompt", "continuity_hint"],
                additionalProperties: false
            }
        }
    },
    required: ["prompts"],
    additionalProperties: false
};

async function createStructuredResponse(client, input, schema, schemaName) {
    const plannerApi = CONFIG.plannerApi === "grok" ? grokApi : openaiApi;
    const response = await plannerApi.createPlannerResponse(
        client,
        input,
        schema,
        schemaName
    );

    if (!response.output_text) {
        throw new Error(`The planner returned no output for ${schemaName}.`);
    }

    try {
        return JSON.parse(response.output_text);
    } catch (error) {
        throw new Error(
            `Could not parse planner response for ${schemaName}: ${error.message}`
        );
    }
}

function validateOutline(outline, characterNames, locationsByName) {
    if (!outline || !Array.isArray(outline.images) || outline.images.length === 0) {
        throw new Error("Invalid series outline: no images.");
    }

    if (outline.image_count !== outline.images.length) {
        throw new Error(
            "Outline image count does not match the number of scenes."
        );
    }

    const description = outline.series_description;

    for (const field of [
        "character",
        "location",
        "visual_style",
        "continuity_rules"
    ]) {
        if (
            typeof description?.[field] !== "string" ||
            !description[field].trim()
        ) {
            throw new Error(
                `Invalid series outline: missing series_description.${field}.`
            );
        }

    }

    outline.images.forEach((image, index) => {
        if (image.number !== index + 1) {
            throw new Error(
                "Invalid outline numbering: image numbers must be consecutive, starting at 1."
            );
        }

        if (!image.location && locationsByName.size === 1) {
            image.location = [...locationsByName.keys()][0];
        }
        const location = locationsByName.get(image.location);
        if (!location) {
            throw new Error(
                `Invalid location for image ${image.number}: use one configured location name.`
            );
        }

        if (
            !Array.isArray(image.subjects) ||
            image.subjects.length === 0 ||
            new Set(image.subjects).size !== image.subjects.length ||
            image.subjects.some(name => !characterNames.has(name))
        ) {
            throw new Error(
                `Invalid subjects for image ${image.number}: list unique configured character names.`
            );
        }

        if (!["portrait", "landscape"].includes(image.orientation)) {
            throw new Error(
                `Invalid orientation for image ${image.number}: ${image.orientation}`
            );
        }

        for (const field of [
            "scene",
            "action",
            "camera_position",
            "framing",
            "state_before",
            "state_after",
            "lighting"
        ]) {
            if (
                typeof image[field] !== "string" ||
                !image[field].trim()
            ) {
                throw new Error(
                    `Invalid outline: image ${image.number} has an empty ${field}.`
                );
            }
        }

        if (
            typeof image.location_view !== "string" ||
            (location.hasLabeledViews && !image.location_view.trim()) ||
            (!location.hasLabeledViews && image.location_view.trim())
        ) {
            const expectation = location.hasLabeledViews
                ? "a non-empty labeled view"
                : "an empty value because this location has no labeled views";
            throw new Error(
                `Invalid location_view for image ${image.number}: expected ${expectation}.`
            );
        }
    });
}

function assembleFinalPrompt(seriesDescription, scenePrompt) {
    return [
        `CHARACTER DESCRIPTION\n${seriesDescription.character}`,
        `LOCATION DESCRIPTION\n${seriesDescription.location}`,
        `SCENE, ACTION AND COMPOSITION\n${scenePrompt}`,
        `PHOTOGRAPHIC STYLE\n${seriesDescription.visual_style}`,
        `GENERAL CONTINUITY REQUIREMENTS\n${seriesDescription.continuity_rules}`
    ].join("\n\n");
}

function validateBatch(batchResult, expectedImages) {
    if (!batchResult || !Array.isArray(batchResult.prompts)) {
        throw new Error("Invalid prompt batch: missing prompts array.");
    }

    if (batchResult.prompts.length !== expectedImages.length) {
        throw new Error(
            `Prompt batch size mismatch: expected ${expectedImages.length}, received ${batchResult.prompts.length}.`
        );
    }

    const expectedNumbers = new Set(
        expectedImages.map(image => image.number)
    );
    const receivedNumbers = new Set();

    for (const item of batchResult.prompts) {
        if (!expectedNumbers.has(item.number)) {
            throw new Error(
                `Unexpected image number ${item.number} in prompt batch.`
            );
        }

        if (receivedNumbers.has(item.number)) {
            throw new Error(
                `Duplicate prompt for image ${item.number}.`
            );
        }

        if (
            typeof item.scene_prompt !== "string" ||
            !item.scene_prompt.trim()
        ) {
            throw new Error(
                `Empty scene prompt for image ${item.number}.`
            );
        }

        if (typeof item.continuity_hint !== "string") {
            throw new Error(
                `Invalid continuity hint for image ${item.number}.`
            );
        }

        receivedNumbers.add(item.number);
    }

    for (const image of expectedImages) {
        if (!receivedNumbers.has(image.number)) {
            throw new Error(
                `Missing prompt for image ${image.number}.`
            );
        }
    }
}

async function createSeriesOutline(
    client,
    outlinePrompt,
    brief,
    characters,
    locations
) {
    // Restrict the structured response itself to configured characters. Prompt
    // guidance alone is not enough to prevent invented subject identifiers.
    const outlineSchema = structuredClone(OUTLINE_SCHEMA);
    outlineSchema.properties.images.items.properties.subjects.items.enum =
        characters.map(character => character.name);

    return createStructuredResponse(
        client,
        [
            {
                role: "user",
                content: [
                    {
                        type: "input_text",
                        text: outlinePrompt
                    },
                    {
                        type: "input_text",
                        text: `CREATIVE BRIEF:\n${brief}`
                    },
                    {
                        type: "input_text",
                        text: `AVAILABLE SUBJECTS (the complete allowed list):\n${characters.map(character => `- ${character.name}`).join("\n")}\n\nEvery image's subjects array must contain only exact names from this list. Do not create identifiers such as SUBJECT 1 for any person or animal mentioned in the brief unless that exact identifier is listed here.`
                    },
                    ...characters.flatMap(character => ([
                        { type: "input_text", text: `CHARACTER REFERENCE: ${character.name}\nDESCRIPTION: ${character.description}` },
                        { type: "input_image", image_url: character.image, detail: "high" }
                    ])),
                    ...locations.flatMap(location => ([
                        { type: "input_text", text: `LOCATION REFERENCE: ${location.name}\nDESCRIPTION: ${location.description}\n${location.viewPrompt}` },
                        { type: "input_image", image_url: location.image, detail: "high" }
                    ]))
                ]
            }
        ],
        outlineSchema,
        "photo_series_outline"
    );
}

async function createPromptBatch(
    client,
    batchPrompt,
    outline,
    batch,
    previousImage,
    characters,
    locations
) {
    const content = [
        {
            type: "input_text",
            text: batchPrompt
        },
        {
            type: "input_text",
            text: `SHARED SERIES DESCRIPTION:\n${JSON.stringify(outline.series_description, null, 2)}`
        },
        {
            type: "input_text",
            text: `COMPLETE CHRONOLOGICAL OUTLINE:\n${JSON.stringify(outline.images, null, 2)}`
        },
        {
            type: "input_text",
            text: previousImage
                ? `SCENE IMMEDIATELY BEFORE THIS BATCH:\n${JSON.stringify(previousImage, null, 2)}`
                : "This is the first batch; there is no preceding scene."
        },
        {
            type: "input_text",
            text: `SCENES TO EXPAND IN THIS BATCH:\n${JSON.stringify(batch, null, 2)}`
        },
        ...characters.flatMap(character => ([
            { type: "input_text", text: `CHARACTER REFERENCE FOR ${character.name}: ${character.description}` },
            { type: "input_image", image_url: character.image, detail: "high" }
        ])),
        ...locations.flatMap(location => ([
            { type: "input_text", text: `LOCATION REFERENCE FOR ${location.name}: ${location.description}\n${location.viewPrompt}` },
            { type: "input_image", image_url: location.image, detail: "high" }
        ]))
    ];

    return createStructuredResponse(
        client,
        [{ role: "user", content }],
        BATCH_SCHEMA,
        "photo_series_prompt_batch"
    );
}

export async function createSeriesPlan(
    client,
    seriesDir,
    seriesConfig,
    { regenerateOutline = false } = {}
) {
    console.log("\nPlanning photographic series...");

    const planPath = path.join(seriesDir, CONFIG.planFile);
    if (fs.existsSync(planPath)) {
        console.log(`Using existing photographic plan: ${planPath}`);
        console.log("Prompt generation time: not recorded (using existing plan).");
        return JSON.parse(fs.readFileSync(planPath, "utf8"));
    }

    const outlinePrompt = readText(OUTLINE_PROMPT_FILE);
    const batchPrompt = readText(BATCH_PROMPT_FILE);

    const briefFile = path.resolve(
        seriesDir,
        seriesConfig.briefFile
    );
    if (!Array.isArray(seriesConfig.characters) || seriesConfig.characters.length === 0) {
        throw new Error("Configuration must include a non-empty characters array; each character needs name, characterSheet, and description.");
    }
    const characters = seriesConfig.characters.map(character => {
        if (!character.name?.trim() || !character.description?.trim() || !character.characterSheet) {
            throw new Error("Each character needs name, characterSheet, and description.");
        }
        return {
            name: character.name.trim(),
            description: character.description.trim(),
            image: readImageDataUrl(path.resolve(seriesDir, character.characterSheet))
        };
    });
    if (!Array.isArray(seriesConfig.locations) || seriesConfig.locations.length === 0) {
        throw new Error("Configuration must include a non-empty locations array; each location needs name, locationSheet, and description.");
    }
    const locations = seriesConfig.locations.map(location => {
        if (!location.name?.trim() || !location.description?.trim() || !location.locationSheet) {
            throw new Error("Each location needs name, locationSheet, and description.");
        }
        return {
            name: location.name.trim(),
            description: location.description.trim(),
            image: readImageDataUrl(path.resolve(seriesDir, location.locationSheet)),
            hasLabeledViews: location.hasLabeledViews ?? true,
            viewPrompt: readText(
                location.hasLabeledViews === false
                    ? LOCATION_NO_VIEWS_PROMPT_FILE
                    : LOCATION_VIEWS_PROMPT_FILE
            )
        };
    });
    const characterNames = new Set(characters.map(character => character.name));
    if (characterNames.size !== characters.length) throw new Error("Character names must be unique.");
    const locationsByName = new Map(locations.map(location => [location.name, location]));
    if (locationsByName.size !== locations.length) throw new Error("Location names must be unique.");

    const brief = readText(briefFile);
    const outlinePath = path.join(seriesDir, CONFIG.outlineFile);

    let outline;

    if (!regenerateOutline && fs.existsSync(outlinePath)) {
        console.log(`\nUsing existing outline: ${outlinePath}`);
        console.log("Series outline generation time: not recorded (using existing outline).");
        outline = JSON.parse(fs.readFileSync(outlinePath, "utf8"));
        validateOutline(outline, characterNames, locationsByName);
        saveJson(outlinePath, outline);
    } else {
        console.log(
            "\nCreating series description and chronological outline..."
        );

        const outlineStartedAt = Date.now();
        try {
            outline = await createSeriesOutline(
                client,
                outlinePrompt,
                brief,
                characters,
                locations
            );

            // Keep the planner's raw response available for manual inspection even
            // when validation rejects it.
            saveJson(outlinePath, outline);
            validateOutline(outline, characterNames, locationsByName);
            saveJson(outlinePath, outline);
        } finally {
            console.log(
                `Series outline generation time: ${formatDuration(Date.now() - outlineStartedAt)}.`
            );
        }

        console.log(
            `Created outline with ${outline.images.length} images.`
        );
        console.log(`Saved outline to ${outlinePath}`);
    }

    const finalImages = [];
    const promptsStartedAt = Date.now();

    for (
        let start = 0;
        start < outline.images.length;
        start += PROMPT_BATCH_SIZE
    ) {
        const batch = outline.images.slice(
            start,
            start + PROMPT_BATCH_SIZE
        );

        const batchNames = new Set(batch.flatMap(image => image.subjects));
        const batchCharacters = characters.filter(character => batchNames.has(character.name));
        const batchLocationNames = new Set(batch.map(image => image.location));
        const batchLocations = locations.filter(location => batchLocationNames.has(location.name));

        const firstNumber = batch[0].number;
        const lastNumber = batch[batch.length - 1].number;

        console.log(
            `\nGenerating detailed prompts for images ${firstNumber}-${lastNumber} of ${outline.image_count}...`
        );

        const previousImage =
            start > 0
                ? outline.images[start - 1]
                : null;

        const batchResult = await createPromptBatch(
            client,
            batchPrompt,
            outline,
            batch,
            previousImage,
            batchCharacters,
            batchLocations
        );

        validateBatch(batchResult, batch);

        const promptsByNumber = new Map(
            batchResult.prompts.map(item => [
                item.number,
                item.scene_prompt
            ])
        );

        for (const image of batch) {
            const scenePrompt = promptsByNumber.get(image.number);
            const batchPromptItem = batchResult.prompts.find(
                item => item.number === image.number
            );
            const prompt = assembleFinalPrompt(
                outline.series_description,
                scenePrompt
            );

            finalImages.push({
                ...image,
                prompt,
                continuity_hint: batchPromptItem.continuity_hint
            });

            console.log(
                `  Image ${image.number}: ${scenePrompt.length.toLocaleString()} scene-specific characters; ${prompt.length.toLocaleString()} final characters`
            );

            if (scenePrompt.length < 400) {
                console.warn(
                    `  WARNING: Scene-specific prompt for image ${image.number} is unusually short.`
                );
            }
        }

        // Persist each completed batch so the plan can be inspected while
        // later prompt batches are still being generated.
        saveJson(planPath, {
            series_title: outline.series_title,
            image_count: outline.image_count,
            series_description: outline.series_description,
            images: finalImages
        });
        console.log(
            `Saved partial prompt plan (${finalImages.length}/${outline.image_count} images) to ${planPath}`
        );
    }

    const plan = {
        series_title: outline.series_title,
        image_count: outline.image_count,
        series_description: outline.series_description,
        images: finalImages
    };

    if (plan.images.length !== plan.image_count) {
        throw new Error(
            `Final plan image count mismatch: expected ${plan.image_count}, generated ${plan.images.length}.`
        );
    }

    const promptLengths = finalImages.map(
        image => image.prompt.length
    );
    const averageLength = Math.round(
        promptLengths.reduce((sum, length) => sum + length, 0) /
            promptLengths.length
    );

    saveJson(planPath, plan);

    console.log(
        `All prompts generated in ${formatDuration(Date.now() - promptsStartedAt)}.`
    );

    console.log(
        `\nCreated plan with ${plan.images.length} images.`
    );
    console.log(
        `Prompt lengths: average ${averageLength.toLocaleString()}, shortest ${Math.min(...promptLengths).toLocaleString()}, longest ${Math.max(...promptLengths).toLocaleString()} characters.`
    );
    console.log(`Saved final prompts to ${planPath}`);

    return plan;
}
