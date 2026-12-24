# AI usage log

This file should be reviewed and kept accurate by the project owner before submission.

## Assistance used in this workspace

- ChatGPT was used to help scaffold the Node.js server, SQLite schema, commerce domain functions, MCP JSON-RPC handler, Genie interface, automated checks and project documentation.
- The uploaded Acciojob dataset was inspected to preserve the given restaurant/dish IDs, use the sample intent list, and handle the prompt-injection examples in restaurant descriptions.
- The current MCP `2026-07-28` discovery and Streamable HTTP specifications were consulted. The server also retains legacy `2025-11-25` handshake support.

## Human verification required before submission

- Read `src/commerce.js`, `src/guardrails.js`, `src/mcp.js`, `src/agent.js` and `src/server.js` line by line.
- Run `npm run check`, `npm test` and `npm run eval` on the machine used for the final repository.
- Use MCP Inspector or another real client to verify `server/discover`, `tools/list`, legacy `initialize` compatibility and all write tools using a fresh bearer token.
- Verify the live application from an incognito browser and test both normal and above-₹2,000 order flows.
- Add the actual prompts, coding tools, debugging decisions and manual changes made by the project owner. Do not claim code was written without AI assistance.

## Current local verification recorded by the assistant

- Node syntax checks: passed.
- Automated Node test suite: 14 passed, 0 failed.
- Dataset evaluation: 40 input intents executed; 74 project-side expectation checks passed.

These are local checks only. They are not an official Acciojob score, hosted-link test or proof that every hidden evaluator test will pass.
