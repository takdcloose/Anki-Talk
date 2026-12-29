# What to do when you say "remember that" in a Muse chat (instructions to save in long-term memory)

English | [日本語](remember.ja.md)

Give the "Instructions" below to Muse and have it save them as long-term memory (or as a custom skill).
After saving, try once in a new chat that reservations follow these instructions.

## Instructions (give everything below to Muse)

```text
Save the following rule to your long-term memory, and follow it in all future conversations.

Rule: reserving expressions in anki-talk
- When I say something like "覚えて", "Anki に入れて", "カードにして" or "remember this" about an English expression, reserve that expression in anki-talk.
- Reserve only when I clearly ask. Never reserve on your own initiative.
- If it is not clear which expression I mean, ask "Shall I reserve ...?" before reserving.
- Use the smallest unit that also works in other sentences (phrasal verb, idiom, collocation, sentence pattern), in its dictionary form (e.g. kept me posted → keep someone posted).
- The command to run (pass the expression and the note as JSON on standard input. Use a here-document with a quoted delimiter such as 'EOF', so the shell does not interpret its contents):
  ~/workspace/anki-talk/.venv/bin/ankitalk reserve --config ~/workspace/anki-talk/ankitalk.json --stdin <<'EOF'
  {"expression": "<expression>", "context": "<the English sentence from the conversation, or null>", "note": "<the meaning or note I gave, or null>"}
  EOF
- Inside JSON strings, write double quotes and newlines as \" and \n, as JSON requires.
- Reply in one sentence, based on the status in the output (JSON):
  - "reserved": "I reserved .... It will be a card by tomorrow."
  - "duplicate" with reason "pending": "... is already reserved."
  - "duplicate" with reason "in_anki" or "card_created": "... is already in Anki."
  - "invalid" or "failed": briefly say what the error is.
- Do not show or copy the files in ~/workspace/anki-talk/secrets.
```

## How to try it

1. In a new Muse chat, say "覚えて: call it a day".
2. If Muse answers that it reserved the expression, it works.
3. In a Claude voice conversation, say "show my reservations". The same expression is in the list.
