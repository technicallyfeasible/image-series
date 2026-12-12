import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

import { CONFIG } from "./config.js";
import {
    detectImageFormat,
    filenameForActualFormat,
    formatDuration
} from "./utils.js";

export async function saveImageOutput(buffer, mimeType, outputFile) {
    const sourceFormat = detectImageFormat(buffer, mimeType);
    const sourceFile = filenameForActualFormat(
        outputFile,
        sourceFormat,
        CONFIG.overwriteImages
    );

    fs.writeFileSync(sourceFile, buffer);

    if (!CONFIG.imageFormatConvertTo) {
        return {
            outputFile: sourceFile,
            actualFormat: sourceFormat
        };
    }

    const targetFormat = CONFIG.imageFormatConvertTo;
    let convertedFile = filenameForActualFormat(
        outputFile,
        targetFormat,
        CONFIG.overwriteImages
    );
    const temporaryFile = path.join(
        path.dirname(convertedFile),
        `.${path.basename(convertedFile)}.${process.pid}.${Date.now()}.tmp`
    );
    const conversionStartedAt = Date.now();

    try {
        const convertedBuffer = await sharp(sourceFile)
            .jpeg({ quality: CONFIG.imageFormatConvertJpgQuality })
            .toBuffer();

        fs.writeFileSync(temporaryFile, convertedBuffer, { flag: "wx" });

        if (fs.existsSync(convertedFile)) {
            if (CONFIG.overwriteImages) {
                fs.unlinkSync(convertedFile);
            } else {
                convertedFile = filenameForActualFormat(
                    outputFile,
                    targetFormat,
                    false
                );
            }
        }

        fs.renameSync(temporaryFile, convertedFile);
        fs.unlinkSync(sourceFile);

        console.log(
            `Converted ${path.basename(sourceFile)} to ${path.basename(convertedFile)} ` +
            `(JPG quality ${CONFIG.imageFormatConvertJpgQuality}) in ` +
            `${formatDuration(Date.now() - conversionStartedAt)}.`
        );

        return {
            outputFile: convertedFile,
            actualFormat: "jpeg"
        };
    } catch (error) {
        if (fs.existsSync(temporaryFile)) {
            fs.unlinkSync(temporaryFile);
        }
        console.error(
            `JPG conversion failed; original image kept at ${sourceFile}.`
        );
        throw error;
    }
}
