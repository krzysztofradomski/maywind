<!-- claude-reflect: learned rules (saved from the band; edit freely) -->
## Learned rules

- Require over 75% test coverage on hot paths, separate unit and e2e tests, use TDD for web code, and add tests when fixing errors.
- Write all code as TypeScript; never create plain JavaScript (.js or .mjs) files in this project.
- Treat the TypeScript SDK as the default reference; any change to the SDK contract must propagate to all other SDKs.
- When merging a pull request, run the tests for all packages before merging.
- Run the full test suite only at the end of a phase; during stages run only the tests affected by the changes.
- Only rebuild the other SDKs when the schema (the SDK contract), the main TypeScript SDK or their own code changes; do not rebuild them otherwise.
- When fixing the admin UI, do not redeploy or rebuild the SDKs.
<!-- end claude-reflect -->
