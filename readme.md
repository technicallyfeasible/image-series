# Image Series

Image Series is a command-line tool for turning a creative brief, named character reference sheets, and named location reference sheets into a consistent sequence of generated photographs. It uses OpenAI or Grok to create a structured scene outline and detailed prompts, then generates each image with OpenAI Images, xAI Grok Imagine, or BytePlus ModelArk.

The workflow is:

1. Read a brief, named character reference sheets, and named location reference sheets from a series folder.
2. Create or reuse a chronological outline and save it as `series-outline.json`.
3. Expand the outline into detailed image prompts, saved as `series-prompts.json`.
4. Generate images sequentially into the same series folder. Optionally, each new image can use the previous generated image as a continuity reference.

## Requirements

- Node.js with npm
- A planner API key for the selected planner: OpenAI or Grok
- An image API key for the selected image provider: OpenAI, Grok, or BytePlus ModelArk

Install dependencies from the project root:

```sh
npm install
```

Create `.env` in the project root and set the API key for the selected planner and image provider. The `.env` file is loaded from the project root. For Grok planning, set `PLANNER_API=grok` and `GROK_API_KEY`; for Grok image generation, set `IMAGE_API=grok` and `GROK_API_KEY`. The same Grok key can be used for both. OpenAI planning and/or image generation use `OPENAI_API_KEY`. For BytePlus image generation, set `IMAGE_API=byteplus` and `BYTEPLUS_API_KEY`.

## Prepare a series

Create a folder for the series containing a JSON configuration, a text brief, and image reference sheets. Paths in the JSON are relative to that JSON file's folder. For example:

```text
my-series/
  series.json
  brief.md
  character-a.png
  character-b.png
  old-town.jpg
  riverside.jpg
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
  "locations": [
    {
      "name": "Old Town",
      "locationSheet": "old-town.jpg",
      "description": "A narrow medieval square with a stone fountain.",
      "hasLabeledViews": true
    },
    {
      "name": "Riverside",
      "locationSheet": "riverside.jpg",
      "description": "A wooden river dock beneath willow trees."
    }
  ],
  "usePreviousImage": true,
  "orientationChangeBehavior": "include_with_prompt"
}
```

`briefFile`, a non-empty `characters` array, and a non-empty `locations` array are required. Each character needs a unique `name`, a `characterSheet` path, and a concise `description`. Each location needs a unique `name`, a `locationSheet` path, and a concise `description`. `hasLabeledViews` is optional and defaults to `true`; set it to `false` when the location sheet has no separately labeled subviews. In that case the outline stores an empty `location_view`, and prompt generation uses the whole sheet as its location reference. Every outline scene selects exactly one configured location, and generation attaches only that location's sheet. Reference images may be PNG, JPG/JPEG, or WebP. `usePreviousImage` is optional and defaults to `false`; when enabled, the latest available image is used as a continuity reference during generation and rerenders. `orientationChangeBehavior` controls what happens when that image's orientation differs from the current scene: `skip` omits it, `include_with_prompt` attaches it and adds direction-specific reframing guidance (the default), and `include` attaches it without extra orientation guidance. The landscape-to-portrait guidance warns against compressing the landscape reference; the portrait-to-landscape guidance asks the model to use the location reference to extend the view. The planner's text continuity hint can still be included when the previous image is skipped. Each outline scene records a `subjects` array of configured character names visible in that photograph.

When `PLANNER_API=grok`, the character and location reference sheets must be PNG or JPG/JPEG; Grok's image-understanding API does not accept WebP input.

## Commands

Run commands from the project root. The only npm script is `generate`; the CLI accepts the path to a series JSON file:

```sh
npm run generate -- ./my-series/series.json
```

This reuses `series-prompts.json` when it already exists; otherwise it creates or reuses the outline, builds the prompt plan, then generates the images. Existing image files are skipped unless `OVERWRITE_IMAGES=true`.

### Edit one image directly

Call an image provider without loading a series configuration, characters, or location sheet:

```sh
npm run generate -- --edit ./photo.png --api=byteplus --prompt "Turn this into a warm film photograph"
```

`--edit` accepts a PNG, JPG/JPEG, or WebP image. `--api` is required and can be `openai`, `grok`, or `byteplus`; the selected provider uses its configured model and image resolution. `--prompt` is the edit instruction. The input image is the only reference image sent. The input's orientation determines portrait or landscape output, while the configured image aspect ratio is preserved.

The result is saved beside the input with the next available numbered variant and the returned image format, for example `photo_2.jpeg`, then `photo_3.jpeg` on a later call. This mode does not read the positional series JSON or use the configured moderation fallback.

To apply the same edit to every supported image directly inside a folder, use `--edit-all`:

```sh
npm run generate -- --edit-all ./photos --api=byteplus --prompt "Turn this into a warm film photograph"
```

`--edit-all` scans the folder's top level (not subfolders), processes PNG, JPG/JPEG, and WebP files in sorted order, and writes a numbered variant beside each input. Files present when the command starts form the input set; outputs created during the run are not processed again. If an image fails, the command reports it and continues with the remaining files, then exits with an error summary.

### Plan without generating images

```sh
npm run generate -- ./my-series/series.json --plan-only
```

Reuses `series-prompts.json` when it already exists; otherwise it creates or reuses `series-outline.json`, builds the prompt plan, and stops before image generation.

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

### Animate selected images

```sh
npm run generate -- ./my-series/series.json --animate 2,5 --duration 6 --prompt "Keep the camera still and use gentle, natural movement."
```

Creates a video for each listed image using the existing plan. For the first planned image, the selected image is pinned as the last frame and Grok generates the opening. When the immediately preceding scene has a generated image, matches both `location` and `location_view`, and has the same planned `orientation`, that previous image is pinned as the first frame and the selected image is pinned as the last frame. A dedicated transition prompt guides the change. In other cases, the selected image is pinned as the first frame for regular image-to-video generation. The scene's `state_before`, `action`, and `state_after` guide the beginning, motion, and ending of the clip. Character sheets for the scene's subjects are sent as additional references. `--prompt` is optional and adds direction for the movement. `--duration <seconds>` optionally overrides `GROK_VIDEO_DURATION` for the run; it must be an integer from 1 to 15. Videos are saved as numbered MP4 files beside the series images; existing videos receive a numbered suffix unless `OVERWRITE_IMAGES=true`.

`--animate` implicitly uses the existing plan. Image numbers must be positive, unique, and comma-separated. The source image must already exist. `--animate` cannot be combined with `--rerender`, `--use-existing-plan`, or `--plan-only`.

### Use a fixed continuity reference

```sh
npm run generate -- ./my-series/series.json --rerender 2,5 --reference ./references/good-image.png
```

`--reference <image-path>` uses that PNG, JPG/JPEG, or WebP as the previous-photograph reference. The configured `orientationChangeBehavior` applies when the reference orientation differs from the current scene. The path is resolved from the current working directory. It overrides `usePreviousImage` and prevents the reference from advancing to newly generated images. It can also be used during normal generation or `--use-existing-plan` runs, not only rerenders. This is useful when you want each scene to retain a consistent reference image rather than inheriting differences from the preceding generated result.

## Environment settings

All settings are optional unless noted. Defaults are defined in `src/config.js`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | unset | Required when `PLANNER_API=openai`, or when `IMAGE_API=openai` / `MODERATION_FALLBACK=openai`. |
| `PLANNER_API` | `openai` | Planner provider: `openai` or `grok`. |
| `IMAGE_API` | `openai` | Image provider: `openai`, `grok`, or `byteplus`. |
| `GROK_API_KEY` | unset | Required when `PLANNER_API=grok`, `IMAGE_API=grok`, `VIDEO_API=grok`, or `MODERATION_FALLBACK=grok`. |
| `GROK_API_BASE_URL` | `https://api.x.ai/v1` | Grok API base URL, used by the planner and video generation. |
| `VIDEO_API` | `grok` | Video provider used by `--animate`; currently supports `grok`. |
| `GROK_VIDEO_MODEL` | `grok-imagine-video-1.5` | Grok video model used by `--animate`. |
| `GROK_VIDEO_DURATION` | `8` | Video duration in seconds, from 1 to 15. |
| `GROK_VIDEO_RESOLUTION` | `720p` | Grok reference-to-video resolution: `480p` or `720p`. |
| `GROK_VIDEO_POLL_INTERVAL_MS` | `5000` | Delay between checks while Grok renders a video; minimum 250 ms. |
| `GROK_VIDEO_TIMEOUT_MS` | `900000` | Maximum wait time for each video request and download. |
| `OPENAI_PLANNER_MODEL` | `gpt-6.1-terra` | OpenAI model used to create the outline and prompts. |
| `OPENAI_PLANNER_EFFORT` | Provider default | Optional OpenAI reasoning effort. Supported values depend on the selected model (for example, `low`, `medium`, `high`, `xhigh`, or `max`). |
| `GROK_PLANNER_MODEL` | `grok-4.7` | Grok model used to create the outline and prompts. |
| `GROK_PLANNER_EFFORT` | `medium` | Grok reasoning effort: `low`, `medium`, `high`, or `xhigh` for the default model. |
| `BYTEPLUS_API_KEY` | unset | Required when `IMAGE_API=byteplus` or `MODERATION_FALLBACK=byteplus`. |
| `BYTEPLUS_ENDPOINT` | `https://ark.ap-southeast.bytepluses.com/api/v3/images/generations` | ModelArk image generation endpoint. |
| `BYTEPLUS_IMAGE_MODEL` | `dola-seedream-5-0-pro-260628` | BytePlus ModelArk image model or endpoint ID. |
| `MODERATION_FALLBACK` | unset | Optional alternate image provider (`openai`, `grok`, or `byteplus`) used after the primary provider exhausts moderation retries. Must differ from `IMAGE_API`. |
| `OPENAI_IMAGE_MODEL` | `gpt-image-2.6-sunburst` | OpenAI image model. |
| `OPENAI_IMAGE_QUALITY` | `high` | OpenAI image quality. |
| `IMAGE_FORMAT` | `jpeg` | Requested output format: `jpeg`, `jpg`, `png`, or `webp`. Actual file extensions follow the returned image format. |
| `IMAGE_FORMAT_CONVERT_TO` | unset | Optional local conversion target after generation or editing. Currently supports `jpg`; converted originals are removed only after successful conversion. |
| `IMAGE_FORMAT_CONVERT_JPG_QUALITY` | `95` | Quality from 1 to 100 for local JPG conversion. Set `IMAGE_FORMAT=png` to request a lossless API source before local JPG conversion. |
| `OPENAI_OUTPUT_COMPRESSION` | `100` | OpenAI JPEG/WebP compression, integer from 0 to 100. |
| `GROK_IMAGE_MODEL` | `grok-imagine-image-2.0` | Grok image model. |
| `GROK_IMAGE_RESOLUTION` | `1.5k` | Grok resolution: `1k`, `1.5k`, or `2k`. |
| `GROK_IMAGE_QUALITY` | `auto` | Grok quality: `low`, `medium`, or `auto`. |
| `IMAGE_LONG_EDGE` | `2560` | Long edge in pixels for OpenAI and BytePlus images. Dimensions are derived from the aspect ratio and validated before generation. |
| `IMAGE_ASPECT_RATIO` | `16:9` | Image aspect ratio; orientation in the plan determines landscape vs portrait. |
| `OVERWRITE_IMAGES` | `false` | Set to `true` to replace canonical output images. |
| `MODERATION_ERROR_RETRIES` | `1` | Additional attempts after a provider reports a moderation rejection. |
| `MAX_REFERENCE_IMAGES` | `5` | Maximum attached references including character sheets, location, and optional previous photograph (2-5). Grok supports up to 5 source images per edit. |

For Grok, the requested aspect ratio must be supported by its image endpoint. See `.env.example` for a commented template of these settings.

Image generation attaches one character sheet per listed subject, the selected location sheet, and optionally the previous image. The default five-image cap therefore allows up to four subjects without continuity, or three with continuity. Grok Imagine supports up to five source images per edit; the shared cap keeps requests within that stricter provider limit.

## Quality gate

The quality gate independently reviews rendered images for major visual flaws and can retry failed images. It is disabled by default.

| Variable | Default | Purpose |
| --- | --- | --- |
| `QUALITY_GATE_ENABLED` | `false` | Set to `true` to judge each rendered series image and automatically retry images the judge fails. |
| `QUALITY_GATE_INCLUDE_REFERENCES` | `false` | Set to `true` to attach the scene's character sheets and location sheet to quality reviews and judge consistency against them. |
| `QUALITY_GATE_API` | `openai` | Vision-capable quality judge API: `openai`, `grok`, or `byteplus`. Uses that provider's configured API key. |
| `QUALITY_GATE_MODEL` | unset | Required when the quality gate is enabled. Choose a fast, low-cost model for the selected API that accepts image input. |
| `QUALITY_GATE_RETRIES` | `2` | Number of additional renders after the first image fails quality review. Must be a non-negative integer. |

The judge receives the original scene prompt and each rendered candidate. It evaluates only anatomy, physical plausibility, and location consistency, and returns its own pass/fail decision and a score from 0 to 10; the score is not compared with a configurable threshold. Severe anatomy or physics flaws, such as twisted or duplicated body parts or body parts passing through one another or solid objects, should fail and receive a score near the bottom of the range. Strong location matching should not offset these flaws.

When `QUALITY_GATE_INCLUDE_REFERENCES=true`, the judge also receives the current scene's character sheets and location sheet. It uses character sheets to assess anatomical plausibility and checks location layout, orientation, persistent environment details, and relative object sizing against the location reference. A mirrored or materially rearranged location is a major failure. Clear mismatches in object identity, number, placement, relative size, or state should fail. The console logs the names of the reference files sent for each quality review.

When a candidate fails, the judge also returns concise, actionable corrections phrased as desired visual results. Each later retry receives all corrections from earlier failed reviews in an **Additional quality information** section alongside the original scene prompt. Generation stops at the first passing candidate. If all candidates fail, the highest-scoring candidate becomes the canonical image (the earliest candidate wins a score tie). Other generated attempts are preserved under numbered suffixes for manual inspection, and any pre-existing canonical image is moved to the highest suffix after those attempts. If the judge API errors, all generated candidates are preserved and their paths are included in the error.

## Files produced

- `series-outline.json` - shared series description and chronological scene outline.
- `series-prompts.json` - final prompt and scene metadata for each image.
- `<series-folder> 001.jpeg`, `<series-folder> 002.jpeg`, etc. - generated images, using the actual returned format extension.
- `<series-folder> 001.mp4`, `<series-folder> 002.mp4`, etc. - generated animations when `--animate` is used.

Both JSON files are written beside the series configuration. The outline and prompt plan are reused when present. The prompt templates used by the planner are in `prompts/`.
