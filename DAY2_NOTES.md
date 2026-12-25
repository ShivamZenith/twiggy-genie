# Twiggy Genie Day 2: conversational cart edits

## Scope
- Supports conversational quantity updates such as "make it two", "set paneer to 2", and simple Hindi quantity phrasing.
- Supports "swap [cart item] for something less spicy" by reading the cart, checking the same restaurant's menu, selecting only an item marked `allowed_for_you`, preserving the current quantity, and replacing only the requested cart line.
- Asks one clarifying question when multiple cart items could match.
- Uses the same `view_cart`, `get_menu`, and `add_to_cart` tool dispatcher used by Genie/MCP.
- Does not place orders or bypass preview / confirmation.

## Apply
Run PowerShell from the project root after extracting this ZIP into the project root:

```powershell
.\apply-day2.ps1
npm run check
npm test
```

## Important
Review the diff before committing. These changes are a Day 2 agent feature, not the required M6 HTTP end-to-end evaluation. Do not claim M6 complete from these tests.
