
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
        return;
    }

    const { width, height } = getImageDimensions(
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

    const result = await client.images.edit({
        model: CONFIG.imageModel,
        image: images,
        prompt: finalPrompt,
        size: `${width}x${height}`,
        quality: CONFIG.imageQuality,
        output_format: CONFIG.imageFormat
    });

    const imageData = result.data?.[0]?.b64_json;

    if (!imageData) {
        throw new Error(`No image returned: ${outputFile}`);
    }

    fs.writeFileSync(
        outputFile,
        Buffer.from(imageData, "base64")
    );

    console.log(`Saved ${outputFile}`);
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
    // Generate remaining photographs
    // --------------------------------------------------

    console.log("\nGenerating photographs...\n");

    for (const image of plan.images.slice(startIndex)) {

        const outputFile = outputFilename(
            seriesDir,
            image.number,
            CONFIG.imageFormat
        );

        // The previous canonical photograph is used
        // as a continuity reference when enabled.
        const previousImageFile =
            usePreviousImage && image.number > 1
                ? outputFilename(
                    seriesDir,
                    image.number - 1,
                    CONFIG.imageFormat
                )
                : null;

        console.log(
            `[${image.number}/${plan.images.length}] ${image.scene}`
        );

        if (previousImageFile) {
            console.log(
                `Continuity reference: ${path.basename(previousImageFile)}`
            );
        }

        await generateImage(
            client,
            image.prompt,
            image.orientation,
            characterFile,
            locationFile,
            outputFile,
            previousImageFile,
            resume
        );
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
    const image = plan.images.find(
        item => item.number === imageNumber
    );

    if (!image) {
        throw new Error(
            `Image ${imageNumber} does not exist in the photographic plan.`
        );
    }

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

    // Use the original preceding image as continuity reference.
    const previousImageFile =
        usePreviousImage && imageNumber > 1
            ? outputFilename(
                seriesDir,
                imageNumber - 1,
                CONFIG.imageFormat
            )
            : null;

    if (previousImageFile && !fs.existsSync(previousImageFile)) {
        throw new Error(
            `Previous image required for continuity was not found: ${previousImageFile}`
        );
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
