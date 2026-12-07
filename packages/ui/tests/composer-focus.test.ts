import { describe, expect, test } from "vitest";

import {
  requestComposerFocus,
  takeComposerFocusRequest,
} from "../src/lib/composer-focus";

describe("Composer focus request", () => {
  test("the request is spent once", () => {
    requestComposerFocus();

    expect(takeComposerFocusRequest()).toBeTruthy();
    expect(takeComposerFocusRequest()).toBeFalsy();
  });

  test("a request that was taken never arrives twice", () => {
    requestComposerFocus();
    requestComposerFocus();

    expect(takeComposerFocusRequest()).toBeTruthy();
    expect(takeComposerFocusRequest()).toBeFalsy();
  });

  test("no request means no focus", () => {
    takeComposerFocusRequest();

    expect(takeComposerFocusRequest()).toBeFalsy();
  });
});
