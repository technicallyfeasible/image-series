import fs from "node:fs";
import path from "node:path";
import Handlebars from "handlebars";

import { CONFIG, projectRoot } from "./config.js";
import * as openaiImageApi from "./openai.js";
import * as grokApi from "./grok.js";
import * as byteplusImageApi from "./byteplus.js";
import { costUsdFromResponse, recordApiCost } from "./costs.js";

import {
    readText,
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
import { judgeImage } from "./quality-gate.js";

const imageApis = {
    openai: openaiImageApi,
    grok: grokApi,
    byteplus: byteplusImageApi
};

const videoApis = {
    grok: grokApi
};

const DEFAULT_ORIENTATION_CHANGE_BEHAVIOR = "include_with_prompt";

function promoteQualityCandidate(candidateFile, outputFile) {
    const parsedOutput = path.parse(outputFile);
    const extensions = ["png", "jpg", "jpeg", "webp"];
    for (const extension of extensions) {
        const existing = path.join(parsedOutput.dir, `${parsedOutput.name}.${extension}`);
        if (!fs.existsSync(existing)) continue;
        const suffixPattern = new RegExp(`^${parsedOutput.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_([0-9]+)\\.(png|jpg|jpeg|webp)$`, "i");
        const largestSuffix = fs.readdirSync(parsedOutput.dir).reduce((largest, filename) => {
            const match = filename.match(suffixPattern);
            return match ? Math.max(largest, Number(match[1])) : largest;
        }, 1);
        const variant = path.join(parsedOutput.dir, `${parsedOutput.name}_${largestSuffix + 1}.${extension}`);
        fs.renameSync(existing, variant);
        console.log(`Preserved existing image as ${path.basename(variant)}.`);
    }
    const candidate = path.parse(candidateFile);
    const promoted = path.join(parsedOutput.dir, `${parsedOutput.name}${candidate.ext}`);
    fs.renameSync(candidateFile, promoted);
    return promoted;
}

function preserveQualityAlternates(candidateFiles, selectedFile, outputFile) {
    const preservedFiles = [];
    for (const candidateFile of candidateFiles) {
        if (candidateFile === selectedFile || !fs.existsSync(candidateFile)) continue;
        const candidate = path.parse(candidateFile);
        const preservedFile = nextImageVariantFilename(outputFile, candidate.ext.slice(1));
        fs.renameSync(candidateFile, preservedFile);
        preservedFiles.push(preservedFile);
    }
    return preservedFiles;
}

function preserveUngradedCandidates(candidateFiles, outputFile) {
    const preservedFiles = [];
    let hasCanonicalImage = Boolean(findExistingImageFile(outputFile));
    for (const candidateFile of candidateFiles) {
        if (!fs.existsSync(candidateFile)) continue;
        const output = path.parse(outputFile);
        const candidate = path.parse(candidateFile);
        const preservedFile = hasCanonicalImage
            ? nextImageVariantFilename(outputFile, candidate.ext.slice(1))
            : path.join(output.dir, `${output.name}${candidate.ext}`);
        fs.renameSync(candidateFile, preservedFile);
        preservedFiles.push(preservedFile);
        hasCanonicalImage = true;
    }
    return preservedFiles;
}

function qualityGateReferencesFor(image, references) {
    if (!CONFIG.qualityGateIncludeReferences) return [];
    return [
        ...references.characterFiles.map((file, index) => ({
            label: `Character sheet for ${image.subjects[index]}`,
            file
        })),
        {
            label: `Location sheet for ${references.locationName}`,
            file: references.locationFile
        }
    ];
}

async function generateQualityGatedImage(judgeClient, prompt, outputFile, renderCandidate, qualityReferences = []) {
    if (!CONFIG.qualityGateEnabled) return renderCandidate(outputFile);

    if (CONFIG.qualityGateIncludeReferences) {
        console.log(
            `Quality review references for ${path.basename(outputFile)}: ` +
            (qualityReferences.length
                ? qualityReferences.map(reference => `${reference.label} (${path.basename(reference.file)})`).join(", ")
                : "none")
        );
    } else {
        console.log(`Quality review references for ${path.basename(outputFile)}: disabled.`);
    }

    let best = null;
    const candidates = [];
    const accumulatedFeedback = [];
    try {
        for (let attempt = 0; attempt <= CONFIG.qualityGateRetries; attempt++) {
            const parsed = path.parse(outputFile);
            const candidateOutput = path.join(
                parsed.dir,
                `.${parsed.name}.quality-${process.pid}-${Date.now()}-${attempt}${parsed.ext}`
            );
            const candidateFile = await renderCandidate(candidateOutput, accumulatedFeedback);
            if (!candidateFile) continue;
            candidates.push(candidateFile);

            let judgment;
            try {
                judgment = await judgeImage(judgeClient, candidateFile, prompt, qualityReferences);
            } catch (error) {
                const preservedFiles = preserveUngradedCandidates(candidates, outputFile);
                error.message = `${error.message} Generated candidate images were preserved without quality review: ${preservedFiles.join(", ")}.`;
                throw error;
            }
            console.log(
                `Quality ${path.basename(outputFile)} attempt ${attempt + 1}: ` +
                `${judgment.score}/10, ${judgment.pass ? "PASS" : "FAIL"}. ` +
                `${judgment.summary}`
            );
            if (judgment.majorFlaws.length) {
                console.log(`Major flaws: ${judgment.majorFlaws.join("; ")}`);
            }
            if (!best || judgment.score > best.score) {
                best = { file: candidateFile, score: judgment.score, pass: judgment.pass };
            }
            if (judgment.pass) {
                best = { file: candidateFile, score: judgment.score, pass: true };
                break;
            }
            for (const instruction of judgment.retryFeedback) {
                accumulatedFeedback.push({ attempt: attempt + 1, instruction });
            }
            if (judgment.retryFeedback.length) {
                console.log(`Feedback for next render: ${judgment.retryFeedback.join("; ")}`);
            }
            if (attempt < CONFIG.qualityGateRetries) {
                console.log(`Quality check failed; rendering retry ${attempt + 1}/${CONFIG.qualityGateRetries}.`);
            }
        }
        if (!best) return null;
        const alternates = preserveQualityAlternates(candidates, best.file, outputFile);
        if (alternates.length) {
            console.log(`Preserved other quality attempts: ${alternates.map(file => path.basename(file)).join(", ")}.`);
        }
        const selected = promoteQualityCandidate(best.file, outputFile);
        console.log(`Selected quality candidate: ${path.basename(selected)} (${best.score}/10).`);
        if (!best.pass) console.warn("Quality retries exhausted without a passing image; saved the highest-scoring candidate.");
        return selected;
    } finally {
        for (const candidate of candidates) {
            if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
        }
    }
}

async function generateImageWithCost(provider, client, request, label) {
    try {
        const result = await imageApis[provider].generateImage(client, request);
        recordApiCost(`${label} (${provider})`, result?.costUsd);
        return result;
    } catch (error) {
        recordApiCost(
            `${label} (${provider})`,
            costUsdFromResponse(error.response?.data)
        );
        throw error;
    }
}

const promptTemplatesDir = path.join(projectRoot, "prompts");
const imageGenerationPromptTemplate = Handlebars.compile(
    readText(path.join(promptTemplatesDir, "image-generation.hbs")),
    { noEscape: true }
);
const videoGenerationPromptTemplate = Handlebars.compile(
    readText(CONFIG.videoPromptFile),
    { noEscape: true }
);
const videoTransitionPromptTemplate = Handlebars.compile(
    readText(CONFIG.videoTransitionPromptFile),
    { noEscape: true }
);
const videoEndFramePromptTemplate = Handlebars.compile(
    readText(CONFIG.videoEndFramePromptFile),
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
        const imageResult = await generateImageWithCost(provider, client, {
            prompt,
            imageFiles: [resolvedInput],
            ...dimensions,
            orientation
        }, `Image edit ${path.basename(resolvedInput)}`);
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
    continuityHint = "",
    orientationChange = null,
    qualityFeedback = []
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
    if (typeof continuityHint === "string" && continuityHint.trim()) {
        normalizedContinuityHint = continuityHint.trim();
    }
    if (previousImageFile) {
        if (!fs.existsSync(previousImageFile)) {
            throw new Error(
                `Previous image not found: ${previousImageFile}`
            );
        }

        imageFiles.push(previousImageFile);
        continuityPrompt = readText(CONFIG.continuityPromptFile);
    }

    const finalPrompt = imageGenerationPromptTemplate({
        scenePrompt: prompt,
        referenceImageOrder: subjectReferenceMap.join("\n"),
        locationName,
        continuityPrompt,
        continuityHint: normalizedContinuityHint,
        landscapeToPortrait: orientationChange?.from === "landscape" &&
            orientationChange?.to === "portrait",
        portraitToLandscape: orientationChange?.from === "portrait" &&
            orientationChange?.to === "landscape",
        previousImageNumber: previousImageFile ? imageFiles.length : "",
        qualityFeedback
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

            imageResult = await generateImageWithCost(activeProvider, client, {
                prompt: finalPrompt,
                imageFiles,
                width,
                height,
                orientation
            }, `Image ${path.basename(outputFile)}`);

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
                    imageResult = await generateImageWithCost(activeProvider, client, {
                        prompt: finalPrompt,
                        imageFiles,
                        width,
                        height,
                        orientation
                    }, `Image ${path.basename(outputFile)}`);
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
    qualityClient,
    seriesDir,
    plan,
    seriesConfig,
    resume = false,
    referenceImage = null
) {
    const usePreviousImage = Boolean(referenceImage) ||
        seriesConfig.usePreviousImage === true;
    const orientationChangeBehavior = seriesConfig.orientationChangeBehavior ||
        DEFAULT_ORIENTATION_CHANGE_BEHAVIOR;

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
    // Generated image orientation comes from the prompt plan. Only inspect
    // dimensions when the user explicitly supplies a separate reference file.
    let lastAvailableImageOrientation = referenceImage
        ? getImageOrientation(referenceImage)
        : null;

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
                lastAvailableImageOrientation = plan.images[i].orientation;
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

        const orientationChanged = Boolean(
            lastAvailableImageFile &&
            lastAvailableImageOrientation !== image.orientation
        );
        const previousImageFile = orientationChanged &&
            orientationChangeBehavior === "skip"
            ? null
            : lastAvailableImageFile;

        if (previousImageFile) {
            console.log(
                `Continuity reference: ${path.basename(previousImageFile)}`
            );
        }
        if (orientationChanged && orientationChangeBehavior === "skip") {
            console.log(
                `Skipping continuity image: orientation changed from ${lastAvailableImageOrientation} to ${image.orientation}.`
            );
        } else if (orientationChanged && orientationChangeBehavior === "include_with_prompt") {
            console.log("Adding orientation-change guidance for the continuity reference.");
        }
        const orientationChange = orientationChanged &&
            orientationChangeBehavior === "include_with_prompt"
            ? { from: lastAvailableImageOrientation, to: image.orientation }
            : null;

        const references = referenceImagesFor(image, seriesDir, seriesConfig, previousImageFile);
        const existingOutput = findExistingImageFile(outputFile);
        const willSkipExisting = Boolean(
            existingOutput && (resume || !CONFIG.overwriteImages)
        );
        const imageStartedAt = Date.now();
        const savedFile = willSkipExisting
            ? existingOutput
            : await generateQualityGatedImage(
                qualityClient,
                image.prompt,
                outputFile,
                (candidateOutput, qualityFeedback) => generateImage(
                    client,
                    image.prompt,
                    image.orientation,
                    image.subjects,
                    references.characterFiles,
                    references.locationName,
                    references.locationFile,
                    candidateOutput,
                    previousImageFile,
                    resume,
                    image.continuity_hint,
                    orientationChange,
                    qualityFeedback
                ),
                qualityGateReferencesFor(image, references)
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
            lastAvailableImageOrientation = image.orientation;
        }
    }

    console.log(formatDurationStatistics("Image generation", generatedImageDurations));

    console.log("\nGeneration completed.");
}

export async function rerenderSingleImage(
    client,
    qualityClient,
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
    const orientationChangeBehavior = seriesConfig.orientationChangeBehavior ||
        DEFAULT_ORIENTATION_CHANGE_BEHAVIOR;

    // Find the most recent available canonical image preceding this image.
    let previousImageFile = referenceImage;
    let previousImageOrientation = referenceImage
        ? getImageOrientation(referenceImage)
        : null;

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
                previousImageOrientation = plan.images[i].orientation;
                break;
            }
        }
    }

    const orientationChanged = Boolean(
        previousImageFile && previousImageOrientation !== image.orientation
    );
    if (orientationChanged && orientationChangeBehavior === "skip") {
        console.log(
            `Skipping continuity image: orientation changed from ${previousImageOrientation} to ${image.orientation}.`
        );
        previousImageFile = null;
    } else if (orientationChanged && orientationChangeBehavior === "include_with_prompt") {
        console.log("Adding orientation-change guidance for the continuity reference.");
    }
    const orientationChange = orientationChanged &&
        orientationChangeBehavior === "include_with_prompt"
        ? { from: previousImageOrientation, to: image.orientation }
        : null;

    const outputFile = CONFIG.qualityGateEnabled
        ? outputFilename(seriesDir, imageNumber, CONFIG.imageFormat)
        : rerenderOutputFilename(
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
    const generatedFile = await generateQualityGatedImage(
        qualityClient,
        image.prompt,
        outputFile,
        (candidateOutput, qualityFeedback) => generateImage(
            client,
            image.prompt,
            image.orientation,
            image.subjects,
            references.characterFiles,
            references.locationName,
            references.locationFile,
            candidateOutput,
            previousImageFile,
            false,
            image.continuity_hint,
            orientationChange,
            qualityFeedback
        ),
        qualityGateReferencesFor(image, references)
    );

    console.log("\nRe-render completed.");
    const generated = Boolean(generatedFile) &&
        (CONFIG.qualityGateEnabled || !existingRerender || CONFIG.overwriteImages);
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

export async function animateSingleImage(seriesDir, plan, seriesConfig, imageNumber, additionalPrompt = "", duration = null) {
    const imageIndex = plan.images.findIndex(item => item.number === imageNumber);
    if (imageIndex === -1) throw new Error(`Image ${imageNumber} does not exist in the photographic plan.`);
    const image = plan.images[imageIndex];
    const currentImageFile = findExistingImageFile(outputFilename(seriesDir, imageNumber, CONFIG.imageFormat));
    if (!currentImageFile) throw new Error(`Source image for image ${imageNumber} not found in ${seriesDir}. Generate it before animating.`);

    const previousImage = imageIndex > 0 ? plan.images[imageIndex - 1] : null;
    const canTransitionFromPrevious = Boolean(
        previousImage &&
        image.location &&
        previousImage.location === image.location &&
        typeof image.location_view === "string" &&
        previousImage.location_view === image.location_view
    );
    const candidatePreviousImageFile = canTransitionFromPrevious
        ? findExistingImageFile(outputFilename(seriesDir, previousImage.number, CONFIG.imageFormat))
        : null;
    const isPinnedTransition = Boolean(
        candidatePreviousImageFile &&
        previousImage.orientation === image.orientation
    );
    const previousImageFile = isPinnedTransition ? candidatePreviousImageFile : null;
    const startingImageFile = isPinnedTransition ? previousImageFile : currentImageFile;
    const isEndFrameOnly = imageIndex === 0 && !isPinnedTransition;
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
        return { name, filename, index: index + (isEndFrameOnly ? 0 : 1) };
    });
    if (characterReferences.length > 14) {
        throw new Error(`Image ${imageNumber} has ${characterReferences.length} character references; Grok video supports at most 14.`);
    }
    const promptTemplate = isPinnedTransition
        ? videoTransitionPromptTemplate
        : isEndFrameOnly
            ? videoEndFramePromptTemplate
            : videoGenerationPromptTemplate;
    const prompt = promptTemplate({
        stateBefore: image.state_before || "",
        action: image.action || "",
        stateAfter: image.state_after || "",
        additionalPrompt: String(additionalPrompt || "").trim(),
        characterReferences
    }).trim();
    const outputFile = videoOutputFilename(seriesDir, imageNumber);

    console.log(`\nAnimating image ${imageNumber}`);
    if (!isEndFrameOnly) console.log(`Starting frame: ${path.basename(startingImageFile)}`);
    if (isPinnedTransition) console.log(`Ending frame: ${path.basename(currentImageFile)}`);
    else if (isEndFrameOnly) console.log(`Ending frame: ${path.basename(currentImageFile)}`);
    console.log(`Output: ${path.basename(outputFile)}`);
    const startedAt = Date.now();
    let video;
    try {
        video = await videoApis[CONFIG.videoApi].generateVideo(null, {
            prompt,
            imageFile: isEndFrameOnly ? null : startingImageFile,
            lastFrameFile: isPinnedTransition || isEndFrameOnly ? currentImageFile : null,
            characterFiles: characterReferences.map(reference => reference.filename),
            duration
        });
        recordApiCost(`Video ${imageNumber} (${CONFIG.videoApi})`, video.costUsd);
    } catch (error) {
        recordApiCost(
            `Video ${imageNumber} (${CONFIG.videoApi})`,
            costUsdFromResponse(error.response?.data)
        );
        throw error;
    }
    fs.writeFileSync(outputFile, video.buffer);
    console.log(`Saved ${outputFile}`);
    console.log(`Animation completed in ${formatDuration(Date.now() - startedAt)}.`);
    return { outputFile, durationMs: Date.now() - startedAt };
}
