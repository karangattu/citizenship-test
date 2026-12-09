# citizenship-test

An online practice test for people who want to take the citizenship test for the United States.

In a quiz, select **Listen to question** to hear it, or **Show question** if you need to read it. Questions use prerecorded AI speech. After a recording plays online, it can replay offline on the same device.

## Languages

The page and all 128 questions are available in English (the default), Spanish, and Simplified Chinese. Use the language selector in the header; the choice is saved on the device, and `?lang=es` or `?lang=zh` also works in the URL. Question audio stays in English, matching the real interview, and in Spanish/Chinese mode the exact official English answers are shown alongside the translation so learners know what to say at the interview.

UI strings live in `translations.js`; question translations live in `questions-es.js` and `questions-zh.js` (one `[question, answers]` entry per question, in the same order as `questions.js`). `node scripts/validate.js` checks that both translations cover every question and answer.
