import {
  expandMessageBlocks,
  normalizeMessage,
  threadDisplayTitle,
} from "../src/chatFormat.js";

const legacy = {
  role: "user",
  content:
    "{'content': [{'type': 'text', 'text': '<timestamp>Thu</timestamp>\\n<user_query>\\nHello world?\\n</user_query>'}]}",
};
console.log("legacy user", normalizeMessage(legacy));

const asst = {
  role: "assistant",
  content:
    "{'content': [{'type': 'text', 'text': 'I will check'}, {'type': 'tool_use', 'name': 'Shell', 'input': {'command': 'ls'}}]}",
};
console.log(
  "asst blocks",
  expandMessageBlocks(asst).map((b) => `${b.kind}:${b.text || b.name || ""}`)
);

console.log(
  "title",
  threadDisplayTitle({
    title: "6a26978a-5d01-433b-a30b-92762be1720d",
    messages: [{ role: "user", content: "Can you visualize Servo?" }],
  })
);
