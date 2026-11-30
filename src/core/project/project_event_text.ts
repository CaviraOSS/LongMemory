/*
*      __                      __  ___
*     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
*    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
*   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
*  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
*                      /____/                                 /____/
*
*  cavira oss (c) 2026  -  nullure (c) 2026
*  ----------------------------------------------------------
*  file  : src/core/project/project_event_text.ts
*  usage : builds the text of the skill and asset events a project stores and embeds
*/

// The text of a skill's event: its name, description and numbered instructions, trimmed, with
// blank and repeated instructions left out. It depends only on these values, so a write that takes
// them from its input can embed the text before it waits for its turn.
export const skill_event_text = (name: string, description: string, instructions: readonly string[]): string => {
    const steps = [...new Set(instructions.map((step) => step.trim()).filter(Boolean))];
    return `${name.trim()}\n\n${description.trim()}\n\n${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}`;
};

// The text of an asset's event: its type, name and description, trimmed.
export const asset_event_text = (type: string, name: string, description: string): string =>
    `${type}: ${name.trim()}\n\n${description.trim()}`;
