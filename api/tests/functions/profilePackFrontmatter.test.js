const assert = require("node:assert/strict");
const { parseProfilePackDocument } = require("../../functions/profilePackFrontmatter");

describe("profile pack frontmatter parser", () => {
  it("normalizes CRLF, keys, quoted lists, booleans, and integers", () => {
    const parsed = parseProfilePackDocument(
      "---\r\nID: 'dating'\r\npolicy_flags: [anti_impersonation, 'anti_harassment']\r\nactive: TRUE\r\nmax_chars: -12\r\n# comment\r\n---\r\n Profile body \r\n",
    );

    assert.deepEqual(parsed, {
      hasFrontmatter: true,
      frontmatter: {
        id: "dating",
        policy_flags: ["anti_impersonation", "anti_harassment"],
        active: true,
        max_chars: -12,
      },
      content: "Profile body",
    });
  });

  it("keeps documents without a complete header as plain content", () => {
    assert.deepEqual(parseProfilePackDocument("  # Legacy profile\nbody  "), {
      hasFrontmatter: false,
      frontmatter: null,
      content: "# Legacy profile\nbody",
    });
    assert.deepEqual(parseProfilePackDocument("---\nid: dating\nbody"), {
      hasFrontmatter: false,
      frontmatter: null,
      content: "---\nid: dating\nbody",
    });
  });

  it("ignores unsupported lines and preserves scalar values and bracketed lists", () => {
    const parsed = parseProfilePackDocument(
      "---\nallowed_tools: one, 'two',\nnot yaml\nempty: []\n---\nBody",
    );

    assert.deepEqual(parsed.frontmatter, {
      allowed_tools: "one, 'two',",
      empty: [],
    });
    assert.equal(parsed.content, "Body");
  });
});
