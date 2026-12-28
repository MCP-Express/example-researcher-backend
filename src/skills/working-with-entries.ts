import { defineSkill } from "@mcpexpress/core";

const instructions = `# Working with entries

Everything on this server is an entry: a signal (\`analytics\`, \`content\`, \`trend\`, \`note\`), an \`idea\` or \`research\`.
Use \`create_entry\`, \`update_entry\`, \`search_entries\` and \`get_entry\`.

## Choosing the type

| Type        | Use it for | Required fields |
| ----------- | ---------- | --------------- |
| \`analytics\` | What happened to our own content in a period | period_start, period_end, summary |
| \`content\`   | A piece published by a competitor or the industry | url, content_type, summary |
| \`trend\`     | A topic gaining attention over a period (a stronger signal than a note) | summary, period_start, period_end |
| \`note\`      | Anything else worth keeping | note |
| \`idea\`      | A possible post | title, why |
| \`research\`  | The research for an idea marked \`needs_research\` | idea_id, summary |

## Creating

1. Check with \`search_entries\` that it is not already there, including rejected ideas.
2. Fill in only what is known. Ask for a missing required field instead of guessing it.
3. Dates are exact days, such as 2026-11-01. Ask which days "last month" means if it is unclear.

## Research summary

Write it in markdown with these parts, and list what was used in \`references\`:

- **Angle**: what the post should argue or show
- **Key points**: with the figures and quotes behind them
- **What others cover and miss**
- **Open questions**: anything unconfirmed, or that only a person can answer

## Revising research

A person can send research back. The idea is \`needs_research\` again and the research has a \`revision_note\` saying
what to change.

1. Read the idea with \`get_entry\`: it comes with the research and its \`revision_note\`.
2. Address everything the note asks for. Keep what it does not question.
3. Save with a single \`update_entry\` on the research entry, not \`create_entry\`, with the full \`summary\` and the full
   \`references\` list. That save marks the idea \`research_ready\` and clears the note, so make it only when done.
4. Say how you addressed the note. If part of it cannot be done, put that under open questions.

Only people write \`revision_note\`.

## Updating

1. Read the entry with \`get_entry\` first, including any edits made by a person.
2. Send only the fields that change.
3. A list is replaced as a whole: when adding to \`references\` or \`signal_ids\`, send the existing items too.
4. Say what changed.

## Rules

- Never make up a figure, quote or link. What cannot be confirmed goes under open questions.
- Only people mark an idea \`needs_research\`, \`written\` or \`rejected\`. Ask them; no tool does it.
`;

export const workingWithEntries = defineSkill({
  name: "working-with-entries",
  description:
    "How to record signals, post ideas and research with create_entry and update_entry: which type to use, its " +
    "required fields, the shape of a research summary, how to revise research that was sent back and how to update safely. Use before adding or changing " +
    "an entry, e.g. 'log my Google Trends notes' or 'save this research'.",
  instructions,
});
