import fs from "node:fs";
import path from "node:path";
import Handlebars from "handlebars";

import { CONFIG, projectRoot } from "./config.js";
import * as openaiImageApi from "./openai.js";
import * as grokImageApi from "./grok.js";
import * as byteplusImageApi from "./byteplus.js";

import {
    readText,
    readImageDataUrl,
    outputFilename,
    rerenderOutputFilename,
    findExistingImageFile,
    getImageDimensions,
    validateDimensions,
    getImageOrientation,
    nextImageVariantFilename,
    formatDuration,
    formatDurationStatistics
} from "./utils.js";
import { saveImageOutput } from "./image-output.js";

const imageApis = {
    openai: openaiImageApi,
    grok: grokImageApi,
    byteplus: byteplusImageApi
};

const promptTemplatesDir = path.join(projectRoot, "prompts");
const imageGenerationPromptTemplate = Handlebars.compile(
    readText(path.join(promptTemplatesDir, "image-generation.hbs")),
    { noEscape: true }
);
const videoGenerationPromptTemplate = Handlebars.compile(
    readText(CONFIG.videoPromptFile),
    { noEscape: true }
);

export async function editImageWithProvider(client, inputFile, prompt, provider) {
    const resolvedInput = path.resolve(inputFile);
    if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isFile()) {
        throw new Error(`Input image not found: ${resolvedInput}`);
    }
    if (!/[.]((png)|(jpe?g)|(webp))$/i.test(resolvedInput)) {
        throw new Error("--edit must point to a PNG, JPG/JPEG, or WebP image.");
    }

    const orientation = getImageOrientation(resolvedInput);
    const dimensions = ["openai", "byteplus"].includes(provider)
        ? getImageDimensions(orientation, CONFIG.imageLongEdge, CONFIG.aspectRatio)
        : {};
    if (["openai", "byteplus"].includes(provider)) {
        validateDimensions(dimensions.width, dimensions.height);
    }

    const settings = provider === "grok"
        ? `${orientation}, ${CONFIG.grokImageResolution}, quality=${CONFIG.grokImageQuality}`
        : provider === "byteplus"
            ? `${dimensions.width}x${dimensions.height}, ${orientation}`
            : `${dimensions.width}x${dimensions.height}, ${orientation}`;
    console.log(`Editing ${path.basename(resolvedInput)} (${settings}, ${provider})...`);

    const editStartedAt = Date.now();
    try {
        const imageResult = await imageApis[provider].generateImage(client, {
            prompt,
            imageFiles: [resolvedInput],
            ...dimensions,
            orientation
        });
        if (!Buffer.isBuffer(imageResult?.buffer)) {
            throw new Error(`No image returned for edit: ${resolvedInput}`);
        }

        const outputBase = nextImageVariantFilename(resolvedInput, CONFIG.imageFormat);
        const savedImage = await saveImageOutput(
            imageResult.buffer,
            imageResult.mimeType,
            outputBase
        );
        console.log(`Saved ${savedImage.outputFile} (${savedImage.actualFormat.toUpperCase()})`);
        console.log(`Image edit completed in ${formatDuration(Date.now() - editStartedAt)}.`);
        return savedImage.outputFile;
    } catch (error) {
        console.log(`Image edit failed after ${formatDuration(Date.now() - editStartedAt)}.`);
        throw error;
    }
}

export async function editAllImagesInFolder(client, folder, prompt, provider) {
    const resolvedFolder = path.resolve(folder);
    if (!fs.existsSync(resolvedFolder) || !fs.statSync(resolvedFolder).isDirectory()) {
        throw new Error(`Image folder not found: ${resolvedFolder}`);
    }

    // Snapshot and sort the input set before writing variants, so generated
    // outputs are never picked up again during this batch.
    const inputFiles = fs.readdirSync(resolvedFolder, { withFileTypes: true })
        .filter(entry => entry.isFile() && /[.]((png)|(jpe?g)|(webp))$/i.test(entry.name))
        .map(entry => path.join(resolvedFolder, entry.name))
        .sort((a, b) => a.localeCompare(b));

    if (inputFiles.length === 0) {
        throw new Error(`No supported PNG, JPG/JPEG, or WebP images found in: ${resolvedFolder}`);
    }

    console.log(`Editing ${inputFiles.length} image(s) in ${resolvedFolder} with ${provider}...`);
    const failures = [];
    const editDurations = [];
    const batchStartedAt = Date.now();

    for (const [index, inputFile] of inputFiles.entries()) {
        console.log(`\n[${index + 1}/${inputFiles.length}] ${path.basename(inputFile)}`);
        const editStartedAt = Date.now();
        try {
            await editImageWithProvider(client, inputFile, prompt, provider);
            editDurations.push(Date.now() - editStartedAt);
        } catch (error) {
            failures.push({ inputFile, error });
            console.error(`Failed ${path.basename(inputFile)}: ${error.message}`);
        }
    }

    const succeeded = inputFiles.length - failures.length;
    console.log(`\nBatch edit completed: ${succeeded} succeeded, ${failures.length} failed.`);
    console.log(`Batch image editing time: ${formatDuration(Date.now() - batchStartedAt)}.`);
    console.log(formatDurationStatistics("Image editing", editDurations));
    if (failures.length > 0) {
        throw new Error(`Batch edit had ${failures.length} failure(s); see the per-image errors above.`);
    }
}

function referenceImagesFor(image, seriesDir, seriesConfig, previousImageFile) {
    const byName = new Map(seriesConfig.characters.map(character => [character.name.trim(), character.characterSheet]));
    const locationsByName = new Map(seriesConfig.locations.map(location => [location.name.trim(), location.locationSheet]));
    const characterFiles = image.subjects.map(name => {
        if (!byName.has(name)) throw new Error(`Unknown subject "${name}" in image ${image.number}.`);
        return path.resolve(seriesDir, byName.get(name));
    });
    const locationName = image.location || (seriesConfig.locations.length === 1
        ? seriesConfig.locations[0].name.trim()
        : null);
    if (!locationName || !locationsByName.has(locationName)) {
        throw new Error(`Unknown or missing location "${image.location}" in image ${image.number}.`);
    }
    const locationFile = path.resolve(seriesDir, locationsByName.get(locationName));
    const files = [...characterFiles, locationFile];
    if (previousImageFile) files.push(previousImageFile);
    if (files.length > CONFIG.maxReferenceImages) {
        throw new Error(`Image ${image.number} needs ${files.length} reference images, exceeding MAX_REFERENCE_IMAGES=${CONFIG.maxReferenceImages} (subjects: ${image.subjects.join(", ")}).`);
    }
    return { characterFiles, locationName, locationFile };
}

export async function generateImage(
    client,
    prompt,
    orientation,
    subjectNames,
    characterFiles,
    locationName,
    locationFile,
    outputFile,
    previousImageFile = null,
    skipExisting = false,
    continuityHint = ""
) {
    const existingFile = findExistingImageFile(outputFile);

    if (
        existingFile &&
        (skipExisting || !CONFIG.overwriteImages)
    ) {
        console.log(`Skipping existing image: ${existingFile}`);
        return existingFile;
    }

    const generationStartedAt = Date.now();

    const { width, height } = getImageDimensions(
        orientation,
        CONFIG.imageLongEdge,
        CONFIG.aspectRatio
    );

    validateDimensions(width, height);

    const generationSettings = CONFIG.imageApi === "grok"
        ? `${orientation}, ${CONFIG.grokImageResolution}, quality=${CONFIG.grokImageQuality}`
        : CONFIG.imageApi === "byteplus"
            ? `${width}x${height}, ${orientation}`
            : `${width}x${height}, ${orientation}` +
            (["jpeg", "jpg", "webp"].includes(CONFIG.imageFormat.toLowerCase())
                ? `, compression=${CONFIG.openaiOutputCompression}`
                : "");

    console.log(
        `Generating ${path.basename(outputFile)} ` +
        `(${generationSettings}, ${CONFIG.imageApi})...`
    );

    // Character references follow scene subject order, then location, then
    // the optional previous photograph.
    const imageFiles = [...characterFiles, locationFile];
    const subjectReferenceMap = characterFiles.map((_filename, index) =>
        `${index + 1}. ${subjectNames[index]} character sheet`
    );
    subjectReferenceMap.push(`${subjectReferenceMap.length + 1}. ${locationName} location reference sheet`);
    if (previousImageFile) {
        subjectReferenceMap.push(
            `${subjectReferenceMap.length + 1}. previous photograph (continuity reference)`
        );
    }
    let continuityPrompt = "";
    let normalizedContinuityHint = "";
    if (previousImageFile) {
        if (!fs.existsSync(previousImageFile)) {
            throw new Error(
                `Previous image not found: ${previousImageFile}`
            );
        }

        imageFiles.push(previousImageFile);
        if (typeof continuityHint === "string" && continuityHint.trim()) {
            normalizedContinuityHint = continuityHint.trim();
        }
        continuityPrompt = readText(CONFIG.continuityPromptFile);
    }

    const finalPrompt = imageGenerationPromptTemplate({
        scenePrompt: prompt,
        referenceImageOrder: subjectReferenceMap.join("\n"),
        locationName,
        continuityPrompt,
        continuityHint: normalizedContinuityHint,
        previousImageNumber: previousImageFile ? imageFiles.length : ""
    }).trim();

    const maxRetries = CONFIG.moderationErrorRetries;
    let imageResult = null;
    let activeProvider = CONFIG.imageApi;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            if (attempt > 0) {
                console.log(
                    `API attempt ${attempt + 1}/${maxRetries + 1}`
                );
            }

            imageResult = await imageApis[activeProvider].generateImage(client, {
                prompt: finalPrompt,
                imageFiles,
                width,
                height,
                orientation
            });

            break;
        } catch (error) {
            if (!imageApis[activeProvider].isModerationError(error)) {
                throw error;
            }

            if (attempt < maxRetries) {
                console.warn(
                    `Moderation rejection for ${path.basename(outputFile)}. ` +
                    `Retrying (${attempt + 1}/${maxRetries})...`
                );
            } else if (activeProvider === CONFIG.imageApi && CONFIG.moderationFallback) {
                activeProvider = CONFIG.moderationFallback;
                console.warn(
                    `Moderation rejected ${CONFIG.imageApi}; retrying with ${activeProvider}.`
                );
                try {
                    imageResult = await imageApis[activeProvider].generateImage(client, {
                        prompt: finalPrompt,
                        imageFiles,
                        width,
                        height,
                        orientation
                    });
                } catch (fallbackError) {
                    if (!imageApis[activeProvider].isModerationError(fallbackError)) throw fallbackError;
                    console.warn(`Skipping ${path.basename(outputFile)}: moderation rejected fallback provider ${activeProvider}.`);
                    console.log(`Image generation attempt took ${formatDuration(Date.now() - generationStartedAt)}.`);
                    return null;
                }
            } else {
                console.warn(
                    `Skipping ${path.basename(outputFile)}: ` +
                    `moderation rejected all ${maxRetries + 1} attempts.`
                );

                console.log(`Image generation attempt took ${formatDuration(Date.now() - generationStartedAt)}.`);
                return null;
            }
        }
    }

    const imageBuffer = imageResult?.buffer;
    if (!Buffer.isBuffer(imageBuffer)) {
        throw new Error(`No image returned: ${outputFile}`);
    }

    // The file signature is authoritative; MIME type is a fallback.
    const savedImage = await saveImageOutput(
        imageBuffer,
        imageResult.mimeType,
        outputFile
    );
    const actualOutputFile = savedImage.outputFile;
    const actualFormat = savedImage.actualFormat;

    if (CONFIG.overwriteImages) {
        const parsedOutput = path.parse(outputFile);

        for (const extension of ["png", "jpg", "jpeg", "webp"]) {
            const alternateFile = path.join(
                parsedOutput.dir,
                `${parsedOutput.name}.${extension}`
            );

            if (alternateFile !== actualOutputFile && fs.existsSync(alternateFile)) {
                fs.unlinkSync(alternateFile);
            }
        }
    }

    console.log(
        `Saved ${actualOutputFile} (${actualFormat.toUpperCase()})`
    );
    console.log(
        `${path.basename(actualOutputFile)} generated in ${formatDuration(Date.now() - generationStartedAt)}.`
    );

    return actualOutputFile;
}

export async function generateSeries(
    client,
    seriesDir,
    plan,
    seriesConfig,
    resume = false,
    referenceImage = null
) {
    const usePreviousImage = Boolean(referenceImage) ||
        seriesConfig.usePreviousImage === true;

    console.log(`Character sheets: ${seriesConfig.characters.map(character => character.name).join(", ")}`);
    console.log(`Locations: ${seriesConfig.locations.map(location => location.name).join(", ")}`);
    console.log(`Previous image reference: ${usePreviousImage}`);
    console.log(`Image API: ${CONFIG.imageApi}` +
        (CONFIG.moderationFallback ? ` (moderation fallback: ${CONFIG.moderationFallback})` : ""));

    // Resume: find the first image missing in every supported format.
    let startIndex = 0;

    if (resume) {
        console.log("\nScanning existing images...");

        startIndex = plan.images.findIndex(image => {
            const expectedFilename = outputFilename(
                seriesDir,
                image.number,
                CONFIG.imageFormat
            );

            return !findExistingImageFile(expectedFilename);
        });

        if (startIndex === -1) {
            console.log("\nAll images have already been generated.");
            console.log(formatDurationStatistics("Image generation", []));
            return;
        }

        const lastCompleted =
            startIndex > 0
                ? plan.images[startIndex - 1].number
                : 0;

        const nextImage = plan.images[startIndex];

        console.log(`Last completed image: ${lastCompleted}`);
        console.log(`Resuming with image: ${nextImage.number}`);
    }

    // Find the last available image before the start index, regardless
    // of whether it was saved as PNG, JPG, JPEG or WebP.
    let lastAvailableImageFile = referenceImage;

    if (!referenceImage && usePreviousImage) {
        for (let i = startIndex - 1; i >= 0; i--) {
            const candidate = outputFilename(
                seriesDir,
                plan.images[i].number,
                CONFIG.imageFormat
            );

            const existing = findExistingImageFile(candidate);

            if (existing) {
                lastAvailableImageFile = existing;
                break;
            }
        }
    }

    console.log("\nGenerating photographs...\n");
    const generatedImageDurations = [];

    for (const image of plan.images.slice(startIndex)) {
        const outputFile = outputFilename(
            seriesDir,
            image.number,
            CONFIG.imageFormat
        );

        console.log(
            `[${image.number}/${plan.images.length}] ${image.scene}`
        );

        if (lastAvailableImageFile) {
            console.log(
                `Continuity reference: ${path.basename(lastAvailableImageFile)}`
            );
        }

        const references = referenceImagesFor(image, seriesDir, seriesConfig, lastAvailableImageFile);
        const existingOutput = findExistingImageFile(outputFile);
        const willSkipExisting = Boolean(
            existingOutput && (resume || !CONFIG.overwriteImages)
        );
        const imageStartedAt = Date.now();
        const savedFile = await generateImage(
            client,
            image.prompt,
            image.orientation,
            image.subjects,
            references.characterFiles,
            references.locationName,
            references.locationFile,
            outputFile,
            lastAvailableImageFile,
            resume,
            image.continuity_hint
        );

        if (willSkipExisting) {
            console.log(
                `Image ${image.number}: skipped existing file (no generation time recorded).`
            );
        } else if (savedFile) {
            generatedImageDurations.push(Date.now() - imageStartedAt);
        }

        // Only advance continuity when an image exists. A moderation skip
        // must not replace the last successful reference.
        if (!referenceImage && usePreviousImage && savedFile) {
            lastAvailableImageFile = savedFile;
        }
    }

    console.log(formatDurationStatistics("Image generation", generatedImageDurations));

    console.log("\nGeneration completed.");
}

export async function rerenderSingleImage(
    client,
    seriesDir,
    plan,
    seriesConfig,
    imageNumber,
    referenceImage = null
) {
    const imageIndex = plan.images.findIndex(
        item => item.number === imageNumber
    );

    if (imageIndex === -1) {
        throw new Error(
            `Image ${imageNumber} does not exist in the photographic plan.`
        );
    }

    const image = plan.images[imageIndex];

    const usePreviousImage = Boolean(referenceImage) ||
        seriesConfig.usePreviousImage === true;

    // Find the most recent available canonical image preceding this image.
    let previousImageFile = referenceImage;

    if (!referenceImage && usePreviousImage) {
        for (let i = imageIndex - 1; i >= 0; i--) {
            const candidate = outputFilename(
                seriesDir,
                plan.images[i].number,
                CONFIG.imageFormat
            );

            const existing = findExistingImageFile(candidate);

            if (existing) {
                previousImageFile = existing;
                break;
            }
        }
    }

    const outputFile = rerenderOutputFilename(
        seriesDir,
        imageNumber,
        CONFIG.imageFormat,
        CONFIG.overwriteImages
    );

    console.log(`\nRe-rendering image ${imageNumber}`);
    console.log(`Scene: ${image.scene}`);

    if (previousImageFile) {
        console.log(
            `Continuity reference: ${path.basename(previousImageFile)}`
        );
    } else if (usePreviousImage) {
        console.log("No previous image available for continuity.");
    }

    console.log(`Output: ${path.basename(outputFile)}`);

    const references = referenceImagesFor(image, seriesDir, seriesConfig, previousImageFile);
    const existingRerender = findExistingImageFile(outputFile);
    const rerenderStartedAt = Date.now();
    const generatedFile = await generateImage(
        client,
        image.prompt,
        image.orientation,
        image.subjects,
        references.characterFiles,
        references.locationName,
        references.locationFile,
        outputFile,
        previousImageFile,
        false,
        image.continuity_hint
    );

    console.log("\nRe-render completed.");
    const generated = Boolean(generatedFile) &&
        (!existingRerender || CONFIG.overwriteImages);
    return {
        generated,
        durationMs: generated ? Date.now() - rerenderStartedAt : null
    };
}

function videoOutputFilename(seriesDir, imageNumber) {
    const prefix = path.basename(seriesDir);
    const base = path.join(seriesDir, `${prefix} ${String(imageNumber).padStart(3, "0")}`);
    if (CONFIG.overwriteImages || !fs.existsSync(`${base}.mp4`)) return `${base}.mp4`;
    let suffix = 2;
    while (fs.existsSync(`${base}_${suffix}.mp4`)) suffix++;
    return `${base}_${suffix}.mp4`;
}

async function grokVideoRequest({ prompt, imageFile, characterFiles }) {
    if (!CONFIG.grokApiKey) throw new Error("GROK_API_KEY is missing (required by VIDEO_API=grok).");
    const headers = {
        Authorization: `Bearer ${CONFIG.grokApiKey}`,
        "Content-Type": "application/json"
    };
    const references = characterFiles.map(filename => ({ url: readImageDataUrl(filename) }));
    const baseUrl = CONFIG.grokApiBaseUrl.replace(/\/$/, "");
    const startResponse = await fetch(`${baseUrl}/videos/generations`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            model: CONFIG.grokVideoModel,
            prompt,
            image: { url: readImageDataUrl(imageFile) },
            ...(references.length ? { reference_images: references } : {}),
            duration: CONFIG.grokVideoDuration,
            resolution: CONFIG.grokVideoResolution
        }),
        signal: AbortSignal.timeout(CONFIG.grokVideoTimeoutMs)
    });
    const startPayload = await startResponse.json().catch(() => ({}));
    if (!startResponse.ok) {
        throw new Error(`Grok video request failed (${startResponse.status}): ${startPayload.error?.message || JSON.stringify(startPayload)}`);
    }
    if (!startPayload.request_id) throw new Error("Grok video API did not return a request_id.");

    const deadline = Date.now() + CONFIG.grokVideoTimeoutMs;
    while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, CONFIG.grokVideoPollIntervalMs));
        const statusResponse = await fetch(`${baseUrl}/videos/${encodeURIComponent(startPayload.request_id)}`, {
            headers: { Authorization: headers.Authorization },
            signal: AbortSignal.timeout(CONFIG.grokVideoTimeoutMs)
        });
        const statusPayload = await statusResponse.json().catch(() => ({}));
        if (!statusResponse.ok) {
            throw new Error(`Grok video polling failed (${statusResponse.status}): ${statusPayload.error?.message || JSON.stringify(statusPayload)}`);
        }
        if (statusPayload.status === "failed") {
            throw new Error(`Grok video generation failed: ${statusPayload.error?.message || JSON.stringify(statusPayload)}`);
        }
        if (statusPayload.status === "done") {
            if (!statusPayload.video?.url) throw new Error("Grok video API completed without a video URL.");
            const videoResponse = await fetch(statusPayload.video.url, {
                signal: AbortSignal.timeout(CONFIG.grokVideoTimeoutMs)
            });
            if (!videoResponse.ok) throw new Error(`Could not download generated video (${videoResponse.status}).`);
            return Buffer.from(await videoResponse.arrayBuffer());
        }
        console.log(`Video generation status: ${statusPayload.status || "pending"}${statusPayload.progress !== undefined ? ` (${statusPayload.progress}%)` : ""}`);
    }
    throw new Error(`Grok video generation timed out after ${formatDuration(CONFIG.grokVideoTimeoutMs)}.`);
}

export async function animateSingleImage(seriesDir, plan, seriesConfig, imageNumber, additionalPrompt = "") {
    const image = plan.images.find(item => item.number === imageNumber);
    if (!image) throw new Error(`Image ${imageNumber} does not exist in the photographic plan.`);
    const sourceFile = findExistingImageFile(outputFilename(seriesDir, imageNumber, CONFIG.imageFormat));
    if (!sourceFile) throw new Error(`Source image for image ${imageNumber} not found in ${seriesDir}. Generate it before animating.`);
    if (!Array.isArray(image.subjects)) throw new Error(`Image ${imageNumber} has no subjects in the photographic plan.`);
    for (const field of ["state_before", "action", "state_after"]) {
        if (typeof image[field] !== "string" || !image[field].trim()) {
            throw new Error(`Image ${imageNumber} has no usable ${field} in the photographic plan.`);
        }
    }

    const charactersByName = new Map(seriesConfig.characters.map(character => [character.name.trim(), character]));
    const characterReferences = image.subjects.map((name, index) => {
        const character = charactersByName.get(name);
        if (!character) throw new Error(`Unknown subject "${name}" in image ${imageNumber}.`);
        const filename = path.resolve(seriesDir, character.characterSheet);
        if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
            throw new Error(`Character sheet not found for ${name}: ${filename}`);
        }
        return { name, filename, index: index + 1 };
    });
    if (characterReferences.length > 14) {
        throw new Error(`Image ${imageNumber} has ${characterReferences.length} character references; Grok video supports at most 14.`);
    }
    const prompt = videoGenerationPromptTemplate({
        stateBefore: image.state_before || "",
        action: image.action || "",
        stateAfter: image.state_after || "",
        additionalPrompt: String(additionalPrompt || "").trim(),
        characterReferences
    }).trim();
    const outputFile = videoOutputFilename(seriesDir, imageNumber);

    console.log(`\nAnimating image ${imageNumber}`);
    console.log(`Starting frame: ${path.basename(sourceFile)}`);
    console.log(`Output: ${path.basename(outputFile)}`);
    const startedAt = Date.now();
    const video = await grokVideoRequest({
        prompt,
        imageFile: sourceFile,
        characterFiles: characterReferences.map(reference => reference.filename)
    });
    fs.writeFileSync(outputFile, video);
    console.log(`Saved ${outputFile}`);
    console.log(`Animation completed in ${formatDuration(Date.now() - startedAt)}.`);
    return { outputFile, durationMs: Date.now() - startedAt };
}
