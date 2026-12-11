import fs from "node:fs";
import path from "node:path";

import { CONFIG } from "./config.js";
import * as openaiImageApi from "./openai.js";
import * as grokImageApi from "./grok.js";
import * as byteplusImageApi from "./byteplus.js";

import {
    readText,
    outputFilename,
    rerenderOutputFilename,
    findExistingImageFile,
    detectImageFormat,
    filenameForActualFormat,
    getImageDimensions,
    validateDimensions,
    getImageOrientation,
    nextImageVariantFilename,
    formatDuration
} from "./utils.js";

const imageApis = {
    openai: openaiImageApi,
    grok: grokImageApi,
    byteplus: byteplusImageApi
};

export async function editImageWithProvider(client, inputFile, prompt, provider) {
    const resolvedInput = path.resolve(inputFile);
    if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isFile()) {
        throw new Error(`Input image not found: ${resolvedInput}`);
    }
    if (!/[.]((png)|(jpe?g)|(webp))$/i.test(resolvedInput)) {
        throw new Error("--edit must point to a PNG, JPG/JPEG, or WebP image.");
    }

    const orientation = getImageOrientation(resolvedInput);
    const dimensions = provider === "openai"
        ? getImageDimensions(orientation, CONFIG.imageLongEdge, CONFIG.aspectRatio)
        : {};
    if (provider === "openai") {
        validateDimensions(dimensions.width, dimensions.height);
    }

    const settings = provider === "grok"
        ? `${orientation}, ${CONFIG.grokImageResolution}, quality=${CONFIG.grokImageQuality}`
        : provider === "byteplus"
            ? `${orientation}, ${CONFIG.byteplusImageResolution}`
            : `${dimensions.width}x${dimensions.height}, ${orientation}`;
    console.log(`Editing ${path.basename(resolvedInput)} (${settings}, ${provider})...`);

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
    const actualFormat = detectImageFormat(imageResult.buffer, imageResult.mimeType);
    const outputFile = filenameForActualFormat(outputBase, actualFormat, false);
    fs.writeFileSync(outputFile, imageResult.buffer);
    console.log(`Saved ${outputFile} (${actualFormat.toUpperCase()})`);
    return outputFile;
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

    for (const [index, inputFile] of inputFiles.entries()) {
        console.log(`\n[${index + 1}/${inputFiles.length}] ${path.basename(inputFile)}`);
        try {
            await editImageWithProvider(client, inputFile, prompt, provider);
        } catch (error) {
            failures.push({ inputFile, error });
            console.error(`Failed ${path.basename(inputFile)}: ${error.message}`);
        }
    }

    const succeeded = inputFiles.length - failures.length;
    console.log(`\nBatch edit completed: ${succeeded} succeeded, ${failures.length} failed.`);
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

    const { width, height } = getImageDimensions(
        orientation,
        CONFIG.imageLongEdge,
        CONFIG.aspectRatio
    );

    validateDimensions(width, height);

    const generationSettings = CONFIG.imageApi === "grok"
        ? `${orientation}, ${CONFIG.grokImageResolution}, quality=${CONFIG.grokImageQuality}`
        : CONFIG.imageApi === "byteplus"
            ? `${orientation}, ${CONFIG.byteplusImageResolution}`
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
    let finalPrompt = prompt;

    finalPrompt += `\n\nREFERENCE IMAGE ORDER\n${subjectReferenceMap.join("\n")}\nMatch each character sheet to the exact named subject in this scene. The ${locationName} location reference follows all character sheets.`;

    if (previousImageFile) {
        if (!fs.existsSync(previousImageFile)) {
            throw new Error(
                `Previous image not found: ${previousImageFile}`
            );
        }

        imageFiles.push(previousImageFile);
        finalPrompt += `\nThe final attached image is reference image ${imageFiles.length}, counting from 1 in the REFERENCE IMAGE ORDER above. It is the previous photograph and is for subject continuity only.`;

        const continuityPrompt = readText(
            CONFIG.continuityPromptFile
        );

        finalPrompt += `\n\n${continuityPrompt}`;

        if (typeof continuityHint === "string" && continuityHint.trim()) {
            finalPrompt += `\n\nIMAGE-SPECIFIC CONTINUITY GUIDANCE\n${continuityHint}`;
        }
    }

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
                    return null;
                }
            } else {
                console.warn(
                    `Skipping ${path.basename(outputFile)}: ` +
                    `moderation rejected all ${maxRetries + 1} attempts.`
                );

                return null;
            }
        }
    }

    const imageBuffer = imageResult?.buffer;
    if (!Buffer.isBuffer(imageBuffer)) {
        throw new Error(`No image returned: ${outputFile}`);
    }

    // The file signature is authoritative; MIME type is a fallback.
    const actualFormat = detectImageFormat(
        imageBuffer,
        imageResult.mimeType
    );

    const actualOutputFile = filenameForActualFormat(
        outputFile,
        actualFormat,
        CONFIG.overwriteImages
    );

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

    fs.writeFileSync(actualOutputFile, imageBuffer);

    console.log(
        `Saved ${actualOutputFile} (${actualFormat.toUpperCase()})`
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
            console.log("Image generation duration statistics unavailable: no new images were generated.");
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

        const imageDuration = Date.now() - imageStartedAt;
        if (willSkipExisting) {
            console.log(
                `Image ${image.number}: skipped existing file (no generation time recorded).`
            );
        } else if (savedFile) {
            generatedImageDurations.push(imageDuration);
            console.log(
                `Image ${image.number} generated in ${formatDuration(imageDuration)}.`
            );
        } else {
            console.log(
                `Image ${image.number} produced no output after ${formatDuration(imageDuration)}.`
            );
        }

        // Only advance continuity when an image exists. A moderation skip
        // must not replace the last successful reference.
        if (!referenceImage && usePreviousImage && savedFile) {
            lastAvailableImageFile = savedFile;
        }
    }

    if (generatedImageDurations.length > 0) {
        const sortedDurations = [...generatedImageDurations].sort((a, b) => a - b);
        const middle = Math.floor(sortedDurations.length / 2);
        const median = sortedDurations.length % 2 === 0
            ? (sortedDurations[middle - 1] + sortedDurations[middle]) / 2
            : sortedDurations[middle];

        console.log(
            `Image generation durations (${generatedImageDurations.length} images): ` +
            `min ${formatDuration(sortedDurations[0])}, ` +
            `median ${formatDuration(median)}, ` +
            `max ${formatDuration(sortedDurations[sortedDurations.length - 1])}.`
        );
    } else {
        console.log("Image generation duration statistics unavailable: no new images were generated.");
    }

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
    await generateImage(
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
}
