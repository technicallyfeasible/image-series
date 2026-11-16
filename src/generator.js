import fs from "node:fs";
import path from "node:path";

import { CONFIG } from "./config.js";
import * as openaiImageApi from "./openai.js";
import * as grokImageApi from "./grok.js";

import {
    readText,
    outputFilename,
    rerenderOutputFilename,
    findExistingImageFile,
    detectImageFormat,
    filenameForActualFormat,
    getImageDimensions,
    validateDimensions
} from "./utils.js";

const imageApi = CONFIG.imageApi === "grok"
    ? grokImageApi
    : openaiImageApi;

export async function generateImage(
    client,
    prompt,
    orientation,
    characterFile,
    locationFile,
    outputFile,
    previousImageFile = null,
    skipExisting = false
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
        : `${width}x${height}, ${orientation}` +
            (["jpeg", "jpg", "webp"].includes(CONFIG.imageFormat.toLowerCase())
                ? `, compression=${CONFIG.openaiOutputCompression}`
                : "");

    console.log(
        `Generating ${path.basename(outputFile)} ` +
        `(${generationSettings}, ${CONFIG.imageApi})...`
    );

    // The first two images always have fixed roles. The previous image,
    // when available, is always the third reference.
    const imageFiles = [characterFile, locationFile];
    let finalPrompt = prompt;

    if (previousImageFile) {
        if (!fs.existsSync(previousImageFile)) {
            throw new Error(
                `Previous image not found: ${previousImageFile}`
            );
        }

        imageFiles.push(previousImageFile);

        const continuityPrompt = readText(
            CONFIG.continuityPromptFile
        );

        finalPrompt += `\n\n${continuityPrompt}`;
    }

    const maxRetries = CONFIG.moderationErrorRetries;
    let imageResult = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            if (attempt > 0) {
                console.log(
                    `API attempt ${attempt + 1}/${maxRetries + 1}`
                );
            }

            imageResult = await imageApi.generateImage(client, {
                prompt: finalPrompt,
                imageFiles,
                width,
                height,
                orientation
            });

            break;
        } catch (error) {
            if (!imageApi.isModerationError(error)) {
                throw error;
            }

            if (attempt < maxRetries) {
                console.warn(
                    `Moderation rejection for ${path.basename(outputFile)}. ` +
                    `Retrying (${attempt + 1}/${maxRetries})...`
                );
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
    resume = false
) {
    const characterFile = path.resolve(
        seriesDir,
        seriesConfig.characterSheet
    );

    const locationFile = path.resolve(
        seriesDir,
        seriesConfig.locationSheet
    );

    const usePreviousImage =
        seriesConfig.usePreviousImage === true;

    console.log(`Character sheet: ${characterFile}`);
    console.log(`Location sheet: ${locationFile}`);
    console.log(`Previous image reference: ${usePreviousImage}`);
    console.log(`Image API: ${CONFIG.imageApi}`);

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
    let lastAvailableImageFile = null;

    if (usePreviousImage) {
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

        const savedFile = await generateImage(
            client,
            image.prompt,
            image.orientation,
            characterFile,
            locationFile,
            outputFile,
            lastAvailableImageFile,
            resume
        );

        // Only advance continuity when an image exists. A moderation skip
        // must not replace the last successful reference.
        if (usePreviousImage && savedFile) {
            lastAvailableImageFile = savedFile;
        }
    }

    console.log("\nGeneration completed.");
}

export async function rerenderSingleImage(
    client,
    seriesDir,
    plan,
    seriesConfig,
    imageNumber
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

    const characterFile = path.resolve(
        seriesDir,
        seriesConfig.characterSheet
    );

    const locationFile = path.resolve(
        seriesDir,
        seriesConfig.locationSheet
    );

    const usePreviousImage =
        seriesConfig.usePreviousImage === true;

    // Find the most recent available canonical image preceding this image.
    let previousImageFile = null;

    if (usePreviousImage) {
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

    await generateImage(
        client,
        image.prompt,
        image.orientation,
        characterFile,
        locationFile,
        outputFile,
        previousImageFile
    );

    console.log("\nRe-render completed.");
}
