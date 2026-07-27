// Conventional commits for humans and the Harness alike.
//
// Agent-authored commits carry a leading `RALPH,` marker inside the subject
// (`feat: RALPH, add the landing page`). config-conventional's subject-case
// rule reads that leading upper-case acronym as sentence-case and rejects it —
// so `sentence-case` is dropped from the disallowed set. start-case,
// pascal-case and upper-case subjects are still refused, which are the styles
// worth catching; the only thing newly permitted is a capitalised first word,
// which is exactly what the marker is.
const config = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "subject-case": [2, "never", ["start-case", "pascal-case", "upper-case"]],
  },
};

export default config;
