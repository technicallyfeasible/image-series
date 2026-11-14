
import fs from "node:fs";
import path from "node:path";
import { toFile } from "openai";

import { CONFIG } from "./config.js";

import {
    readText,
    outputFilename,
    rerenderOutputFilename,
    getImageDimensions,
    validateDimensions
} from "./utils.js";

// Load an image with an explicitly defined MIME type.
async function loadImage(filename) {

    if (!fs.existsSync(filename)) {
        throw new Error(`Reference image not found: ${filename}`);
    }

    const ext = path.extname(filename).toLowerCase();

    const mimeTypes = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp"
    };

    const mimeType = mimeTypes[ext];

    if (!mimeType) {
        throw new Error(`Unsupported image format: ${filename}`);
    }

    return await toFile(
        fs.createReadStream(filename),
        path.basename(filename),
        { type: mimeType }
    );
}

function isModerationError(error) {
    return (
        error.code === "moderation_blocked" ||
        error.type === "image_generation_user_error"
    );
}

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
    if (
        fs.existsSync(outputFile) &&
        (skipExisting || !CONFIG.overwriteImages)
    ) {
        console.log(`Skipping existing image: ${outputFile}`);
        return false;
    }

    const {width, height} = getImageDimensions(
        orientation,
        CONFIG.imageLongEdge,
        CONFIG.aspectRatio
    );

    validateDimensions(width, height);

    console.log(
        `Generating ${path.basename(outputFile)} ` +
        `(${width}x${height}, ${orientation})...`
    );

    // The first two images always have fixed roles.
    const images = await Promise.all([
        loadImage(characterFile),
        loadImage(locationFile)
    ]);

    let finalPrompt = prompt;

    if (previousImageFile) {

        if (!fs.existsSync(previousImageFile)) {
            throw new Error(
                `Previous image not found: ${previousImageFile}`
            );
        }

        images.push(await loadImage(previousImageFile));

        const continuityPrompt = readText(
            CONFIG.continuityPromptFile
        );

        finalPrompt += `\n\n${continuityPrompt}`;
    }


    const maxRetries = CONFIG.moderationErrorRetries;
    let result = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {

        try {
            if (attempt > 0) {
                console.log(
                    `API attempt ${attempt + 1}/${maxRetries + 1}`
                );
            }

            result = await client.images.edit({
                model: CONFIG.imageModel,
                image: images,
                prompt: finalPrompt,
                size: `${width}x${height}`,
                quality: CONFIG.imageQuality,
                output_format: CONFIG.imageFormat
            });

            break;

        } catch (error) {

            if (!isModerationError(error)) {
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

                return false;
            }
        }
    }

    const imageData = result?.data?.[0]?.b64_json;

    if (!imageData) {
        throw new Error(`No image returned: ${outputFile}`);
    }

    fs.writeFileSync(
        outputFile,
        Buffer.from(imageData, "base64")
    );

    console.log(`Saved ${outputFile}`);

    return true;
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

    // --------------------------------------------------
    // Resume: find the first missing canonical image
    // --------------------------------------------------

    let startIndex = 0;

    if (resume) {
        console.log("\nScanning existing images...");

        startIndex = plan.images.findIndex(image => {
            const filename = outputFilename(
                seriesDir,
                image.number,
                CONFIG.imageFormat
            );

            return !fs.existsSync(filename);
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

        console.log(
            `Last completed image: ${lastCompleted}`
        );

        console.log(
            `Resuming with image: ${nextImage.number}`
        );
    }

    // --------------------------------------------------
    // Find the last available image before the start
    // index. This is the initial continuity reference.
    // --------------------------------------------------

    let lastAvailableImageFile = null;

    if (usePreviousImage) {
        for (let i = startIndex - 1; i >= 0; i--) {
            const candidate = outputFilename(
                seriesDir,
                plan.images[i].number,
                CONFIG.imageFormat
            );

            if (fs.existsSync(candidate)) {
                lastAvailableImageFile = candidate;
                break;
            }
        }
    }

    // --------------------------------------------------
    // Generate remaining photographs
    // --------------------------------------------------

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

        await generateImage(
            client,
            image.prompt,
            image.orientation,
            characterFile,
            locationFile,
            outputFile,
            lastAvailableImageFile,
            resume
        );

        // Update the reference only if the output exists.
        // This also handles images skipped after moderation errors.
        if (usePreviousImage && fs.existsSync(outputFile)) {
            lastAvailableImageFile = outputFile;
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

    // Find the most recent available canonical image
    // preceding this image in the photographic plan.
    let previousImageFile = null;

    if (usePreviousImage) {
        for (let i = imageIndex - 1; i >= 0; i--) {
            const candidate = outputFilename(
                seriesDir,
                plan.images[i].number,
                CONFIG.imageFormat
            );

            if (fs.existsSync(candidate)) {
                previousImageFile = candidate;
                break;
            }
        }
    }

    // Determine whether to overwrite or create a new version.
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
