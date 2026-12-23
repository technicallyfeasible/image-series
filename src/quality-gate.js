import fs from "node:fs";
import path from "node:path";
import Handlebars from "handlebars";

import { CONFIG, projectRoot } from "./config.js";
import { readText } from "./utils.js";

const qualityGatePromptTemplate = Handlebars.compile(
    readText(path.join(projectRoot, "prompts", "quality-gate.hbs")),
    { noEscape: true }
);

const MIME_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp"
};

function imageDataUrl(filename) {
    const mimeType = MIME_TYPES[path.extname(filename).toLowerCase()];
    if (!mimeType) throw new Error(`Unsupported quality-gate image format: ${filename}`);
    return `data:${mimeType};base64,${fs.readFileSync(filename).toString("base64")}`;
}

export async function judgeImage(client, imageFile, prompt, references = []) {
    const includeReferences = CONFIG.qualityGateIncludeReferences && references.length > 0;
    const result = await client.chat.completions.create({
        model: CONFIG.qualityGateModel,
        response_format: { type: "json_object" },
        messages: [{
            role: "user",
            content: [
                {
                    type: "text",
                    text: qualityGatePromptTemplate({
                        scenePrompt: prompt,
                        includeReferences,
                        references: includeReferences ? references : []
                    }).trim()
                },
                { type: "image_url", image_url: { url: imageDataUrl(imageFile), detail: "high" } },
                ...(includeReferences ? references.map(reference => ({
                    type: "image_url",
                    image_url: { url: imageDataUrl(reference.file), detail: "high" }
                })) : [])
            ]
        }]
    });
    const text = result.choices?.[0]?.message?.content;
    if (typeof text !== "string") throw new Error("Quality judge returned no JSON text.");
    let judgment;
    try {
        judgment = JSON.parse(text);
    } catch {
        throw new Error("Quality judge returned invalid JSON.");
    }
    if (typeof judgment.score !== "number" || !Number.isFinite(judgment.score) || judgment.score < 0 || judgment.score > 10) {
        throw new Error("Quality judge score must be a number from 0 to 10.");
    }
    if (typeof judgment.pass !== "boolean") throw new Error("Quality judge pass must be a boolean.");
    if (!Array.isArray(judgment.major_flaws) || typeof judgment.summary !== "string") {
        throw new Error("Quality judge response must include major_flaws and summary.");
    }
    return {
        score: judgment.score,
        pass: judgment.pass,
        majorFlaws: judgment.major_flaws.map(String),
        summary: judgment.summary,
        costUsd: null
    };
}
