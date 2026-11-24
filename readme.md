# Image Series

Image Series is a command-line tool for turning a creative brief, named character reference sheets, and a location reference into a consistent sequence of generated photographs. It uses OpenAI to create a structured scene outline and detailed prompts, then generates each image with OpenAI Images, xAI Grok Imagine, or BytePlus ModelArk.

The workflow is:

1. Read a brief, named character reference sheets, and a location reference sheet from a series folder.
2. Create or reuse a chronological outline and save it as `series-outline.json`.
3. Expand the outline into detailed image prompts, saved as `series-prompts.json`.
4. Generate images sequentially into the same series folder. Optionally, each new image can use the previous generated image as a continuity reference.

## Requirements

- Node.js with npm
- An OpenAI API key for planning (required for every run)
- An image API key for the selected image provider: OpenAI (same OpenAI key) or Grok

Install dependencies from the project root:

```sh
npm install
```

Create `.env` in the project root and set `OPENAI_API_KEY`. The `.env` file is loaded from the project root. For Grok, set `IMAGE_API=grok` and `GROK_API_KEY`. For BytePlus, set `IMAGE_API=byteplus` and `BYTEPLUS_API_KEY`.

## Prepare a series

Create a folder for the series containing a JSON configuration, a text brief, and image reference sheets. Paths in the JSON are relative to that JSON file's folder. For example:

```text
my-series/
  series.json
  brief.md
  character-a.png
  character-b.png
  location.jpg
```

Example `my-series/series.json`:

```json
{
  "briefFile": "brief.md",
  "characters": [
    {
      "name": "Mira",
      "characterSheet": "character-a.png",
      "description": "A short-haired adult with a small scar through the left eyebrow."
    },
    {
      "name": "Jonah",
      "characterSheet": "character-b.png",
      "description": "A tall adult with curly dark hair and round glasses."
    }
  ],
  "locationSheet": "location.jpg",
  "usePreviousImage": true
}
```

`briefFile`, `locationSheet`, and a non-empty `characters` array are required. Each character needs a unique `name`, a `characterSheet` path, and a concise `description`. Reference images may be PNG, JPG/JPEG, or WebP. `usePreviousImage` is optional and defaults to `false`; when enabled, the previous available image is added as a continuity reference during generation and rerenders. Each outline scene records a `subjects` array of configured character names visible in that photograph.

## Commands

Run commands from the project root. The only npm script is `generate`; the CLI accepts the path to a series JSON file:

```sh
npm run generate -- ./my-series/series.json
```

This creates or reuses the outline, builds a fresh prompt plan, then generates the images. Existing image files are skipped unless `OVERWRITE_IMAGES=true`.

### Plan without generating images

```sh
npm run generate -- ./my-series/series.json --plan-only
```

Creates or reuses `series-outline.json`, builds `series-prompts.json`, and stops before image generation.

### Generate from an existing plan

```sh
npm run generate -- ./my-series/series.json --use-existing-plan
```

Loads `series-prompts.json` without rebuilding it and generates any missing images. This is useful for resuming an interrupted series.

### Rerender selected images

```sh
npm run generate -- ./my-series/series.json --rerender 2,5
```

Renders the listed image numbers from the existing `series-prompts.json`. Unless overwrite mode is enabled, rerenders are saved as numbered variants (for example, `my-series 002_2.jpeg`) instead of replacing the original.

`--rerender` implicitly uses the existing plan. Image numbers must be positive, unique, and comma-separated. `--plan-only` cannot be combined with `--use-existing-plan` or `--rerender`.

### Use a fixed continuity reference

```sh
npm run generate -- ./my-series/series.json --rerender 2,5 --reference ./references/good-image.png
```

`--reference <image-path>` uses that PNG, JPG/JPEG, or WebP as the previous-photograph reference for every generated image in the run. The path is resolved from the current working directory. It overrides `usePreviousImage` and prevents the reference from advancing to newly generated images. It can also be used during normal generation or `--use-existing-plan` runs, not only rerenders. This is useful when you want each scene to retain a consistent reference image rather than inheriting differences from the preceding generated result.

## Environment settings

All settings are optional unless noted. Defaults are defined in `src/config.js`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | required | OpenAI key for planning; also used for image generation when `IMAGE_API=openai`. |
| `IMAGE_API` | `openai` | Image provider: `openai`, `grok`, or `byteplus`. |
| `GROK_API_KEY` | unset | Required when `IMAGE_API=grok`. |
| `BYTEPLUS_API_KEY` | unset | Required when `IMAGE_API=byteplus` or `MODERATION_FALLBACK=byteplus`. |
| `BYTEPLUS_ENDPOINT` | `https://ark.ap-southeast.bytepluses.com/api/v3/images/generations` | ModelArk image generation endpoint. |
| `BYTEPLUS_IMAGE_MODEL` | `dola-seedream-5-0-pro-260628` | BytePlus ModelArk image model or endpoint ID. |
| `MODERATION_FALLBACK` | unset | Optional alternate image provider (`openai`, `grok`, or `byteplus`) used after the primary provider exhausts moderation retries. Must differ from `IMAGE_API`. |
| `OPENAI_PLANNER_MODEL` | `gpt-6.1-terra` | Model used to create the outline and prompts. |
| `OPENAI_IMAGE_MODEL` | `gpt-image-2.6-sunburst` | OpenAI image model. |
| `IMAGE_QUALITY` | `high` | OpenAI image quality. |
| `IMAGE_FORMAT` | `jpeg` | Requested output format: `jpeg`, `jpg`, `png`, or `webp`. Actual file extensions follow the returned image format. |
| `OPENAI_OUTPUT_COMPRESSION` | `100` | OpenAI JPEG/WebP compression, integer from 0 to 100. |
| `GROK_IMAGE_MODEL` | `grok-imagine-image-2.0` | Grok image model. |
| `GROK_IMAGE_RESOLUTION` | `1.5k` | Grok resolution: `1k`, `1.5k`, or `2k`. |
| `GROK_IMAGE_QUALITY` | `auto` | Grok quality: `low`, `medium`, or `auto`. |
| `IMAGE_LONG_EDGE` | `2560` | Long edge in pixels for OpenAI images. Dimensions are derived from the aspect ratio and validated before generation. |
| `IMAGE_ASPECT_RATIO` | `16:9` | Image aspect ratio; orientation in the plan determines landscape vs portrait. |
| `OVERWRITE_IMAGES` | `false` | Set to `true` to replace canonical output images. |
| `MODERATION_ERROR_RETRIES` | `1` | Additional attempts after a provider reports a moderation rejection. |
| `MAX_REFERENCE_IMAGES` | `5` | Maximum attached references including character sheets, location, and optional previous photograph (2-5). Grok supports up to 5 source images per edit. |

For Grok, the requested aspect ratio must be supported by its image endpoint. See `.env.example` for a commented template of these settings.

Image generation attaches one character sheet per listed subject, then the location sheet and optionally the previous image. The default five-image cap therefore allows up to four subjects without continuity, or three with continuity. Grok Imagine supports up to five source images per edit; the shared cap keeps requests within that stricter provider limit.

## Files produced

- `series-outline.json` - shared series description and chronological scene outline.
- `series-prompts.json` - final prompt and scene metadata for each image.
- `<series-folder> 001.jpeg`, `<series-folder> 002.jpeg`, etc. - generated images, using the actual returned format extension.

Both JSON files are written beside the series configuration. The outline is reused on later planning runs, while the prompt plan is rebuilt unless `--use-existing-plan` or `--rerender` is specified. The prompt templates used by the planner are in `prompts/`.
