import { describe, expect, test } from "vitest";

import {
  requestComposerFocus,
  takeComposerFocusRequest,
} from "../src/blocks/composer/composer-focus";

describe("Composer focus request", () => {
  test("a request reaches one taker only", () => {
    requestComposerFocus();

    expect(takeComposerFocusRequest()).toBeTruthy();
    expect(takeComposerFocusRequest()).toBeFalsy();
  });
});
