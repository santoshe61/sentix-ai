---
"sentix-ai": minor
---

Widget header now has two buttons, maximize and close. Close asks "Hide popup or End chat" (`features.showEndChatOnClose`, default `true`; `false` just hides), and End chat can ask "Keep chatting or End chat" first (`features.confirmBeforeEndingChat`, default `false`; replaces `confirmEndChat`, still honoured but deprecated). After a chat ends the popup hides itself `features.closeDelayAfterEnd` seconds later (default 3, after the rating is submitted). The launcher icon (`appearance.chatIcon`) and the bot avatar (`identity.avatar`) take an image URL or inline SVG. All remaining widget copy (button titles, placeholders, rating text, dialog text) is overridable through `i18n.strings`. The composer shows hover and focus feedback. Messages, the typing dots, the popup and fullscreen now animate (`appearance.animations`, off for visitors who prefer reduced motion), and bubbles have a small tail pointing at their sender.
