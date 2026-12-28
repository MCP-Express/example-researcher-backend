# Concept

A place to build blog posts from the ground up: collect signals, turn them into post ideas, research them, and get a
first draft.

```
signals  →  post idea  →  research  →  first draft  →  human review and finalizing
```

- **Signals** are what suggests a post is worth writing.
- A **post idea** comes out of one or more signals, so it is always clear why it was proposed.
- **Research** happens on an idea, and gives what is needed to write the post.
- A **first draft** comes out of the research.
- A person then takes over the draft, reviews it and finalizes it manually.

## Pillars

Every signal belongs to a pillar. These are the pillars for now, and more can be added.

| Pillar              | What the signal is about                                   |
| ------------------- | ---------------------------------------------------------- |
| Analytics           | What the results of our own content show                   |
| Content             | What competitors and the industry are publishing           |
| Trends              | Topics that are gaining attention                          |
| Notes               | Anything else worth keeping: thoughts, questions, requests |

## Who does the work

At the start, people can add all the signals. Agents take on that work later, adding signals the same way people do.
People decide which ideas are worth pursuing.

## Scope

The system ends at the first draft. Finalizing and publishing are done by hand, outside it.

This replaces the earlier idea of a fully automated blogging system. The MCP server follows this document; the UI and
the first draft are still to come.

## Data objects

### Analytics signal

A short summary of what happened in a period, with key numbers where they help.

| Field        | Type | Required | Notes |
| ------------ | ---- | -------- | ----- |
| Period start | Date | Yes      | First day covered |
| Period end   | Date | Yes      | Last day covered; same as the start for a single day |
| Summary      | Text | Yes      | What happened and why it matters |
| Key numbers  | Text | No       | Two or three numbers that support the summary, ideally with a comparison |
| Source       | Link | No       | The report it came from |
| Added date   | Date | Automatic | When the signal was added |
| Added by     | Text | No        | Who added it, if known |

Periods are exact dates (`2026-11-01` to `2026-11-30`), not labels such as "last month".

### Content signal

A piece of content published by someone else.

| Field           | Type   | Required  | Notes |
| --------------- | ------ | --------- | ----- |
| URL             | Link   | Yes       | The same URL is only added once |
| Content type    | Choice | Yes       | `competitor` or `industry` |
| Content summary | Text   | Yes       | What the piece says |
| Why it matters  | Text   | No        | What it suggests for our own posts |
| Published date  | Date   | No        | When the piece came out, if known |
| Added date      | Date   | Automatic | When the signal was added |
| Added by        | Text   | No        | Who added it, if known |

### Trend signal

What you see when studying trends (for example on Google Trends), written in your own words. It is a stronger signal
than a note.

| Field        | Type | Required  | Notes |
| ------------ | ---- | --------- | ----- |
| Summary      | Text | Yes       | What is gaining attention |
| Period start | Date | Yes       | First day looked at |
| Period end   | Date | Yes       | Last day looked at |
| Source       | Link | No        | For example, a Google Trends page |
| Added date   | Date | Automatic | When the signal was added |
| Added by     | Text | No        | Who added it, if known |

### Note signal

Free text for anything else worth keeping.

| Field        | Type | Required  | Notes |
| ------------ | ---- | --------- | ----- |
| Note         | Text | Yes       | Written freely |
| Period start | Date | No        | For a note about a stretch of time |
| Period end   | Date | No        | Set together with the start |
| Source       | Link | No        | Where it came from |
| Added date   | Date | Automatic | When the signal was added |
| Added by     | Text | No        | Who added it, if known |

### Post idea

| Field        | Type    | Required  | Notes |
| ------------ | ------- | --------- | ----- |
| Title        | Text    | Yes       | A working title |
| Why          | Text    | Yes       | What makes it worth writing |
| Signals      | Signals | No        | The ones behind it, of any type; a signal can support several ideas |
| Status       | Choice  | Yes       | `open`, `needs_research`, `research_ready`, `written` or `rejected` |
| Added date   | Date    | Automatic | When the idea was added |
| Added by     | Text    | No        | Who added it, if known |

| Status           | Meaning |
| ---------------- | ------- |
| `open`           | The idea is still being checked |
| `needs_research` | The researcher can work on it |
| `research_ready` | The researcher has finished |
| `written`        | A person has written the post; they set this by hand on a `research_ready` idea |
| `rejected`       | A person decided not to pursue it; it is kept so it is not proposed again |

### Research

One per idea.

| Field        | Type       | Required  | Notes |
| ------------ | ---------- | --------- | ----- |
| Idea         | Idea       | Yes       | The idea it belongs to |
| Summary      | Text       | Yes       | Our research, in full, including the figures and quotes that matter |
| References   | References | No        | What was used in the research |
| Revision note | Text      | No        | What a person wants changed when they send the research back |
| Updated date | Date       | Automatic | When it was last changed |

A person can send finished research back by writing a revision note and marking the idea `needs_research` again. The
researcher updates the same research, which marks the idea `research_ready` and clears the note. There is one note at
a time and no history of earlier notes or versions.

### Reference

Something used in the research. No copy of the page is stored.

| Field        | Type | Required | Notes |
| ------------ | ---- | -------- | ----- |
| Link         | Link | Yes      | Where it is |
| Title        | Text | Yes      | So the list is readable |
| What we used | Text | No       | One line, such as "pricing figures" |

## Tools

Every data object is an **entry**, so the same tools work for all of them.

| Tool             | What it does |
| ---------------- | ------------ |
| `create_entry`   | Creates an entry. `type` is `analytics`, `content`, `trend`, `note`, `idea` or `research`. |
| `update_entry`   | Changes only the fields sent and leaves the rest as they are |
| `search_entries` | Finds entries by type, status, date range or words |
| `get_entry`      | Reads one entry in full; an idea comes with its signals, research and references |

References are part of a research entry, not entries of their own.

Rules:

- The tool description lists the required fields for each type, and a call that misses one gets a clear error.
- A new idea starts as `open`. Creating its research marks it `research_ready`, as does updating the research of an idea
  that was marked `needs_research` again.
- `update_entry` cannot change `type` or the added date, or set an idea to `needs_research`, `written` or `rejected`.
  People make those decisions.
- No tool writes a revision note. Like the decision to send research back, it comes from a person.
- A list, such as references or an idea's signals, is replaced as a whole. To add an item, send the existing ones too.
- No tool deletes anything.

## Skills

The server only explains how to record entries. How to research or come up with ideas is up to the person or agent
using it, so there is one skill.

### Working with entries

**Choosing the type**

| Type        | Use it for |
| ----------- | ---------- |
| `analytics` | What happened to our own content in a period |
| `content`   | A piece published by a competitor or the industry |
| `trend`     | A topic gaining attention over a period |
| `note`      | Anything else worth keeping |
| `idea`      | A possible post |
| `research`  | The research for an idea marked `needs_research` |

Fill in only what is known. Ask for a missing required field instead of guessing it.

**Research summary**

- **Angle**: what the post should argue or show
- **Key points**: with the figures and quotes behind them
- **What others cover and miss**
- **Open questions**: anything unconfirmed, or that only a person can answer

List what was used as references.

**Revising**

Research that was sent back has a revision note. Address it, keep what it does not question, and save it in one update
with the full summary and references.

**Updating**

1. Read the entry first, including any edits made by a person.
2. Change only what was asked.
3. When adding to a list, send the existing items too.
4. Say what changed.

Never make up a figure, quote or link. What cannot be confirmed goes under open questions.
