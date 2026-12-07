import { describe, expect, test } from "vitest";

import {
  checkEnglishCommitMessage,
  checkNoTicketInSubject,
} from "../commitlint.config.js";

describe("commitlint local rules", () => {
  test("rejects Linear keys in the commit subject", () => {
    expect(
      checkNoTicketInSubject({ subject: "fix AIFY0-42 login bug" })[0]
    ).toBeFalsy();
    expect(
      checkNoTicketInSubject({ subject: "fix login bug" })[0]
    ).toBeTruthy();
  });

  test("rejects Chinese prose in commit messages", () => {
    expect(
      checkEnglishCommitMessage({ raw: "fix(ui): 修复按钮样式" })[0]
    ).toBeFalsy();
    expect(
      checkEnglishCommitMessage({
        raw: "fix(ui): fix button label\n\nRefs: AIFY0-12",
      })[0]
    ).toBeTruthy();
  });

  test("allows quoted Chinese UI labels inside backticks", () => {
    expect(
      checkEnglishCommitMessage({
        raw: "fix(ui): rename `发送` label to `提交`",
      })[0]
    ).toBeTruthy();
  });
});
