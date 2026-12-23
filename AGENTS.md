# Repository guidance

- This repository is a Node.js command-line application using ES modules. Follow the existing JavaScript style and keep provider-specific API handling in the provider modules.
- Put all model-facing prompt text in `prompts/`. Use Markdown for static prompt text and Handlebars templates (`.hbs`) when prompt content includes runtime inputs. Do not embed prompt prose in JavaScript; load prompt files and render templates using the established project pattern.
- When adding or changing environment settings, update `src/config.js`, `.env.example`, and the environment settings documentation in `readme.md` together.
- Keep generated series artifacts in the configured series folder and preserve the existing output naming and resume behavior unless a feature explicitly changes them.
- Do not commit API keys or other secrets.
- Use Conventional Commits for all commit messages (for example, `feat(quality-gate): include reference sheets in reviews`).
