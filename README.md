# Street Tasks

WeChat mini program for short-lived neighborhood tasks.

## North Star

Nearby short-lived information should be easy to confirm, update, and close.

The app has no fixed service area. Users can browse and publish tasks from any current location.

## What Is Included

- Map-first task browsing around the user's current location and visible map region.
- Location-agnostic identity on the map, publish, profile, and admin surfaces.
- "Find one" discovery action for sparse maps, jumping to a random nearby post.
- Publish flow with category-specific guidance, lost/found direction, place, coordinate, and expiry controls.
- Publish-success sharing prompt and detail-page share metadata.
- Task detail page with comments, confirm, stale, resolve, and report actions.
- Local duplicate prevention for repeated trust actions on the same post.
- Local login, with an admin-only management tab controlled by the local admin code in `utils/config.js`.
- Management console for search, risk filtering, reported/stale/hidden review, user feedback, and hide/close actions.
- CloudBase-backed posts, reactions, comments, feedback, and viral attribution events when `utils/config.js` cloud settings are enabled. Local mock storage is used only when CloudBase is disabled for development; enabled CloudBase publish/comment failures do not silently fall back to local success.

## Run Locally

1. Open this folder in WeChat DevTools.
2. Use `project.config.json`; the placeholder appid is `touristappid`.
3. Run `npm run check:json` for a basic config sanity check.

For local-only development, the app falls back to `wx` local storage. For shared user data, deploy the `posts` cloud function and create the `posts`, `post_reactions`, `post_comments`, `feedback_items`, `viral_attribution_events`, and `admins` collections in CloudBase.

Posts with images require CloudBase Storage. The current synchronous safety-check path accepts up to 4 JPG/JPEG/PNG images under 1MB each and no larger than 750×1334, rejects unknown types or dimensions, uploads them to CloudBase Storage, and saves only `cloud://` file IDs. If cloud upload, safety checking, or cloud post creation fails, image posts fail explicitly instead of falling back to local-only image paths.

## Product Scope

The current version intentionally keeps the product focused: map, publish, detail, structured trust actions, and admin-lite moderation. Deferred items are tracked in `TODOS.md`.
