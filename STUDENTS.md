# What is this thing? (a guide for the team)

This document explains **RulesBot**, the Slack bot that answers FIRST Robotics
Competition (FRC) rules questions for the team, in plain English. No prior programming
experience required. If you've never written a line of code, you should be able to read
this straight through. If you have written code before, the last section points you at the
actual files so you can go explore.

## The problem we're solving

Every season, FIRST publishes a Game Manual, well over a hundred pages of robot rules, game
rules, arena drawings, and scoring tables. Then, all season long, it publishes **Team
Updates** that change some of those rules. Somewhere in that pile is the answer to "how much
can the robot weigh?" or "can we push FUEL out of the field?", but finding it means
remembering which document, scrolling through it, and then checking whether a later Team
Update changed it.

RulesBot lives in Slack. You `@`-mention it with a question, and a few seconds later it
replies with an answer **and tells you exactly which document and page it came from**,
so you can go check the original if you want to. If it doesn't know, it says so, instead
of guessing.

## Walking through one question, start to finish

Say someone types:

> `@rulesbot What is the maximum weight allowed for the robot?`

Here's everything that happens between hitting enter and the reply showing up:

1. **Slack tells our bot about it.** Slack doesn't run our code directly. It sends a
   message over the internet to a small program we run (more on where, below) saying
   "someone mentioned you, here's what they said."
2. **The bot checks the question is real.** Every message includes a kind of digital
   signature so we can tell it genuinely came from Slack and not someone pretending to
   be Slack. (This matters more than it sounds; see the "signatures" box below.)
3. **The bot works out what you're really asking.** A small, fast AI model reads the
   question (and the earlier messages, if it's a reply in a thread) and decides two things:
   *which season* the question is about (see "Seasons" below), and how to phrase it as a
   search using the manual's own words. If you ask "can we shoot FUEL out of the field?",
   it knows the manual calls that "ejecting SCORING ELEMENTS from the FIELD," which makes
   the right rule much easier to find.
4. **The bot turns that search into a list of numbers.** This is the part that sounds
   like magic but isn't; see "What's an embedding?" below. The short version: a
   sentence gets converted into a list of about a thousand numbers that capture roughly
   what it *means*, not just what words it uses.
5. **The bot compares those numbers against every chunk of every document** from that
   season, which have already been converted into the same kind of number-lists ahead of
   time (see "ingestion," below). Whichever chunks are numerically "closest" to the
   question are probably the most relevant ones. This is called **similarity search**.
6. **The best-matching excerpts get handed to Claude** (the AI model that writes the
   actual answer) along with the question, and instructions like "only answer using
   these excerpts, cite everything, and say so if you're not sure."
7. **Claude writes an answer** and, critically, has to say *which* excerpt(s) it used
   for *each* claim. Our code double-checks that every citation Claude gives us actually
   points at a real excerpt we sent it, so Claude can't just make up a source.
8. **The bot posts the answer back in the Slack thread**, with a "Sources:" list at the
   bottom, and, if the answer involved a diagram or table rather than plain text, a
   picture of the actual page.

All of that happens in a few seconds, for a few cents, and none of it involves a human
re-reading the game manual.

## Key ideas, explained without jargon

### "Ingestion": turning PDFs into something searchable

Before the bot can answer anything, someone (probably you, whenever a new Team Update
comes out) runs a separate program that:
1. Opens every PDF and pulls out the text, page by page.
2. Cuts each document into **chunks**: bite-sized pieces, roughly a rule or two each, each
   one remembering which page(s) it came from. We chunk instead of searching whole
   documents because a whole 160-page manual is too much information to hand to an AI
   for every question. We want just the relevant rule.
3. Converts every chunk into that number-list mentioned above (an "embedding").
4. Saves all of this (the chunks and their number-lists) into a couple of files that
   get shipped along with the bot's code.

This only needs to happen when documents change (a new Team Update, a new season), not
for every question, which is why it's a separate, offline step instead of something the
bot does live.

### What's an embedding, really?

Imagine you had to describe every sentence in the game manual using only three numbers:
"how much is this about *scoring*," "how much is this about *safety*," and "how much is
this about *robot size*." A sentence about point values might score high on the first
number and near-zero on the others. A sentence about the robot's starting size might score
high on the third.

An embedding is that idea, but with about a thousand numbers instead of three, and the
"categories" aren't things a human labeled. They're patterns a machine-learning model
learned by reading enormous amounts of text. The exact numbers don't mean anything you
could name, but two sentences that mean similar things end up with similar number-lists.
That's the whole trick: turn "does this text answer this question" into "are these two
lists of numbers close together," which a computer can check very fast. For this
project that takes well under a hundredth of a second, even checking every chunk of every
document, because there are only a few hundred chunks per season. That's also why we don't
need a fancy database for this: we can just check every chunk directly, every time, and
it's still instant.

### Seasons: why the bot knows "this year" from "last year"

Every FRC season is a completely different game: 2026 is REBUILT, 2025 was REEFSCAPE,
2024 was CRESCENDO. A rule from last year's game can be flat-out wrong for this year's.
So every document, and every chunk cut from it, is labeled with its **season** and
**game name**.

When you ask a question, the planner from step 3 decides which season(s) you mean:
- Most questions are about **this season** (the newest one the bot has documents for), so
  that's the default.
- If you name a year or a game ("what was the weight limit last year?", "in CRESCENDO..."),
  it searches that season instead.
- If you're comparing ("how did bumpers change since REEFSCAPE?"), it searches both, and the
  answer says which season each rule comes from.

If you ask about a season the bot doesn't have documents for, it tells you ("I don't have
the 2023 FRC documents indexed yet") instead of quietly answering with this year's rules.
Right now it has 2026 (REBUILT), 2025 (REEFSCAPE), and 2024 (CRESCENDO).

The "current season" isn't a setting anyone has to remember to change: it's simply the
newest season in the documents. When the 2027 manual gets loaded, 2027 becomes the default
automatically.

### Why does it sometimes say "I don't know"?

This is on purpose, and it's the single most important design decision in the whole
project. AI models are very good at sounding confident even when they're wrong. This is
sometimes called "hallucinating." For a bot whose whole job is being a trustworthy
source of rules information, a confident wrong answer is worse than no answer.

So the bot is explicitly told: if the excerpts you were given don't actually answer the
question, say you don't know, instead of guessing from general knowledge. Combined with
the citation-checking mentioned above (every citation must point at a real excerpt), this
means the bot structurally *can't* make something up and pass it off as an official rule.
Either it's grounded in an actual document, or it says it doesn't know.

### How does it know which document wins if two disagree?

Team Updates change the Game Manual mid-season, and a later Team Update can change an
earlier one. Rather than trying to teach the AI to read dates and figure out which rule is
newest on the fly (which is fragile), each document has two pieces of information attached
when it's ingested: a **precedence rank** (the Game Manual is `0`, Team Update 7 is `107`,
Team Update 16 is `116`: higher wins) and an **effective date**. Every excerpt handed to
Claude carries this information, and the instructions say: higher rank wins, and if
there's a tie, the more recent one wins.

There's one important catch: this only applies **within the same season**. A 2024 Team
Update has a high rank, but it says nothing about the 2026 game, so it must never "win"
against the 2026 manual. The instructions tell Claude that excerpts from different seasons
never override each other.

Adding a new Team Update is then just one entry in a metadata file. Nobody has to rewrite
instructions by hand.

Once a season is over, FIRST publishes a final version of the manual with every Team Update
already folded in, and we switch to just that one document. That's why each season in the
documents list has a single entry.

### Blue boxes: advice versus the actual rule

If you've read an FRC manual, you've seen the light-blue boxes under many rules. They hold
warnings, notes, examples, the reasoning behind a rule, and suggested "best practices" for
following it. The manual itself says blue boxes "do not carry the weight of the actual rule":
if a blue box and a rule ever disagree, the rule wins. That's a big difference when the
question is "are we *allowed* to do this?"

The catch is that when a program pulls the text out of a PDF, the box disappears and only the
words are left, so the bot couldn't tell rule text from blue-box advice. To fix that, ingestion
also turns every page into a small picture and checks which lines of text sit on a light-blue
background. Those lines get wrapped in a label like *[Blue box: guidance, not rule text]*
before they're stored. Claude is told what that label means, so it bases "required" or "not
allowed" on the rules themselves, and when it uses something from a blue box it says so, e.g.
"the manual's guidance suggests wrapping a string around the robot…".

### Why do some answers include a picture?

Not everything in these documents is text. Field drawings, robot size limits, and
scoring tables are often diagrams or tables that don't extract as readable text at all.
During ingestion, pages that look mostly like diagrams (very little extractable text, or
pages we've flagged by hand) get a second treatment: they're rendered as images and shown
to an AI model that can *see* pictures, which writes a text description of what's in the
diagram or table. That description gets folded into the chunk so it's searchable like
anything else, and the original page image gets saved too, so if an answer ends up citing
that content, the bot can attach the actual page alongside the text answer.

### Where does the bot actually run, and why Slack?

The bot's code lives on **Firebase Cloud Functions**, a service that runs a small
program only when something triggers it (like a Slack mention) rather than needing a
computer running 24/7. This keeps cost near zero for a low-traffic team bot: you
only "pay" for the few seconds of computer time it takes to actually answer a question.

Slack talks to that program over the internet using something called a **webhook**: Slack
sends a request (essentially "hey, this happened"), our program reads it, does its work,
and replies with the message contents.

### A word about "signatures" (skip if you're not curious)

Because our bot's Slack-facing address is public on the internet, anyone could in theory
try to send it a fake message pretending to be from Slack. To stop that, every real
message from Slack is accompanied by a signature computed from a secret key that only
Slack and our bot know. Our bot recomputes that signature itself and checks it matches
before doing anything; if it doesn't match, the message gets rejected. This is a very
common pattern anywhere a service on the internet needs to trust that a message really
came from where it claims to.

## The two halves of the project

If you go looking at the code, it's split into two independent pieces:

- **`ingest/`**: the offline part described above (PDFs → chunks → embeddings). You run
  this yourself, on your own computer, whenever documents change. It is *not* part of
  the deployed bot.
- **`functions/`**: the actual deployed bot: receiving Slack messages, working out the
  season, searching the chunks `ingest/` produced, asking Claude for an answer, and
  replying.

`README.md` has the full technical architecture and design reasoning if you want more
depth than this document goes into, plus the practical how-to-run-it instructions,
including how to add a new Team Update.

## If you want to explore the code

Some good starting points, roughly in the order a question flows through them:

- `functions/src/index.ts`: where a Slack message first arrives.
- `functions/src/generation/planQuery.ts`: the planner that picks the season and rewrites
  the question into a search.
- `functions/src/retrieval/search.ts`: the similarity-search step (surprisingly short!).
- `functions/src/generation/answerQuestion.ts`: where the question + excerpts get sent
  to Claude, and citations get checked.
- `ingest/documents.json`: the list of documents, with each one's season, rank, and date.
- `ingest/src/chunk.ts`: how a document gets cut into chunks.
- `ingest/src/buildIndex.ts`: the ingestion pipeline that ties everything together.

You don't need to understand all of it at once. Pick one file, read the comments, and
see if you can trace what happens to a single question or a single document as it moves
through the system.
