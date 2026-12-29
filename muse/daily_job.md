# Daily job (instructions for Muse's schedule feature)

English | [日本語](daily_job.ja.md)

Add the "Job instructions" below to Muse's schedule feature as a job that runs once a day.
The example time is 5:00 every morning (Asia/Tokyo). A few minutes off is fine.

## Job instructions (use everything below as the body of the job)

```text
Run the anki-talk daily job. Do the steps below in exactly this order.

Setup
- Working folder: ~/workspace/anki-talk
- Command: ~/workspace/anki-talk/.venv/bin/ankitalk
- Config file: ~/workspace/anki-talk/ankitalk.json
- Below, these three are written as AT=~/workspace/anki-talk, CMD="$AT/.venv/bin/ankitalk" and CFG="$AT/ankitalk.json".
- The commands print JSON. Base your decisions on that output as it is.

Never do these
- Do not show, copy or edit the files in $AT/secrets. Do not write their contents in replies or logs.
- Do not add --allow-initial-download to the sync command.
- Do not edit ankitalk.json or collection.anki2 by hand.
- Do not touch the Anki collection or AnkiWeb in any way other than these steps.

Steps
1. Create today's working folder: DIR="$AT/jobs/$(date +%F)"; mkdir -p "$DIR"
2. Get the pending reservations: "$CMD" pending --config "$CFG"
   Each item in reservations (id, expression, context, note) is an expression to turn into a card today.
   Even if there are 0, always run step 4 (it updates the vocabulary).
3. For each reservation, create these two in $DIR:
   a. The card content: $DIR/card-<id>.json (format in "Card content format" below)
   b. The illustration: generate one image of the scene in the example sentence and save it in $DIR, named for example image-<id>.webp (PNG, JPEG or WebP). Put the file name in "image" in card-<id>.json.
   If you cannot make the content or the illustration for a reservation, do not create its card-<id>.json, and go on to the next one. (It is recorded as failed automatically and tried again tomorrow.)
   Do not make audio. (The command in step 4 makes it.)
4. Add the cards, sync, report and update the vocabulary, all in one command: "$CMD" process --config "$CFG" --specs-dir "$DIR"
   Do not run add-card, sync, report and so on one by one instead of this command. The vocabulary is updated only inside process.
   - Exit code 0 (status "done"): success.
   - Exit code 1 (status "partial" or "failed"): something failed. Check failed and problems.
   - Exit code 3 (status "stopped"): the AnkiWeb sync needs a decision from the owner. Nothing was changed. Do not run it again.
5. Delete working folders older than 30 days: find "$AT/jobs" -mindepth 1 -maxdepth 1 -type d -mtime +30 -exec rm -rf {} +
6. Send me a short report.
   - The list of added expressions (added). If there are 0, say "No new cards today".
   - If anything failed, one line per expression with the reason.
   - If the status is "stopped", say "I stopped because the AnkiWeb sync needs a full sync. Sync AnkiDroid, then let me know".
   - The vocabulary update: status and count (and conversation) in vocabulary in the output. If vocabulary is null, say "I could not update the vocabulary".
   - If there are problems, tell me all of them without leaving anything out.

Card content format (card-<id>.json)
{
  "reservation_id": <the reservation's id>,
  "sentence": "The example sentence. Wrap only the expression to learn in <mark> and </mark>",
  "meaning_en": "An English definition of the expression (one sentence)",
  "meaning_ja": "The meaning of the expression in Japanese. The core meaning first, then a short note if needed",
  "translation_ja": "A natural Japanese translation of the example sentence",
  "ipa": "The pronunciation of the expression (e.g. /kiːp miː ˈpoʊstɪd/)",
  "part_of_speech": "The part of speech or type (e.g. Phrasal verb, Idiom, Collocation, Phrase)",
  "synonyms": "2 or 3 synonyms or similar expressions, each with a short note in Japanese on how it differs, separated by / (e.g. keep me updated（ほぼ同じ意味） / keep me in the loop（情報共有の輪に入れておく）)",
  "word_parts": "The expression split into parts (e.g. keep + me + posted. Leave out if not useful)",
  "part_meanings": "The meaning of each part (leave out if not useful)",
  "frequency": "How often it is used in daily life, in Japanese (e.g. よく使う, ときどき使う. Optional)",
  "image": "image-<id>.webp"
}

Content rules
- One expression per card. Use the reservation's expression as it is.
- The example sentence is natural English that can be used as it is in daily life. 8 to 16 words, one sentence.
- If the reservation has a context (the sentence from the conversation), base the example sentence on that scene.
- Wrap only the smallest unit of the expression to learn in <mark>, in the form it has in the sentence (including inflected forms). Use only one <mark>.
- Do not use HTML tags other than <mark>, Markdown, or emoji.
- If the reservation has a note, reflect it in the meaning and the example sentence.
- Always include synonyms. Choose expressions that are really used in daily conversation, and add a short note in Japanese on how the meaning or nuance differs. If there is no exact synonym, choose an expression with a close meaning and write how it differs.

Illustration rules
- Draw the scene in the example sentence. Do not draw a literal picture of the words.
- A simple, bright, flat illustration. Landscape, 4:3.
- No text in the image.
- No real people, logos or brands.
```

## After adding the job

1. Run the job once by hand, and check that the report from step 6 arrives.
2. On days with 0 reservations, step 4 still syncs with AnkiWeb and updates the vocabulary. Cards you add in AnkiDroid are used in Claude conversations from the next day.
