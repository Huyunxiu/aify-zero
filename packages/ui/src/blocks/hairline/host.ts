/*
 * `kernel.js` and `type-case.js` are copied byte for byte from the hairline
 * skill; the kernel header keeps its upstream sha256. npm has
 * `@lucasmarkes/hairline` (MIT), but that package carries no type-case figure
 * and exports no kernel, so the engine is kept here.
 */
import kernelSource from "./kernel.js?raw";
import typeCaseSource from "./type-case.js?raw";

/**
 * The accessible name of the figure. It is the `means` of `type-case.js`, kept
 * here because the stage needs the name before the figure mounts.
 */
export const TYPE_CASE_MEANS =
  "一只浅浅的活字盘，薄壁隔出九格，九格全空；虚线字模标出一个模型本该占据的位置，指针点到哪格，它就跟到哪格。";

/** The middle of the figure's range, 5 to 13. */
export const TYPE_CASE_VALUE = 9;

type HairlineRead = { textContent: string };

type HairlineFigure = {
  mount(
    host: { stage: HTMLElement; svg: SVGElement; read: HairlineRead },
    value: number
  ): { set: (value: number) => void; destroy: () => void };
};

type HairlineKernel = {
  inject: (root: Document) => void;
  mk: (
    tag: string,
    attrs: Record<string, string>,
    parent: Element
  ) => SVGElement;
};

type HairlineRuntime = { kernel: HairlineKernel; figure: HairlineFigure };

let runtime: HairlineRuntime | undefined;

/**
 * Builds the kernel and the figure one time.
 *
 * `kernel.js` and `type-case.js` are classic scripts: the kernel defines `HL`,
 * and the figure calls the global `hairline`. Running both texts in one function
 * keeps them byte for byte, and gives the figure the two names it expects.
 */
function loadRuntime(): HairlineRuntime {
  if (runtime !== undefined) {
    return runtime;
  }

  let registered: HairlineFigure | undefined;
  // The kernel is fixed upstream, so its text stays as it is and runs here.
  // oxlint-disable-next-line typescript/no-implied-eval, no-new-func -- The fixed classic script must run without edits.
  const build = new Function(
    "hairline",
    `${kernelSource}\n${typeCaseSource}\nreturn HL;`
  ) as (register: (figure: HairlineFigure) => void) => HairlineKernel;
  const kernel = build((next) => {
    registered = next;
  });

  if (registered === undefined) {
    throw new Error("hairline: type-case did not register a figure");
  }

  runtime = { figure: registered, kernel };
  return runtime;
}

/**
 * Mounts the type-case figure on a stage and returns its teardown.
 *
 * `inject` records the document it dressed, so a second call does nothing.
 * The box that holds the stage is the reader's size and name; the svg, the
 * pointer listeners, and the frame loop live only between mount and destroy.
 */
export function mountTypeCase(stage: HTMLElement, value: number) {
  const { figure, kernel } = loadRuntime();
  kernel.inject(document);

  const svg = kernel.mk(
    "svg",
    { "aria-hidden": "true", viewBox: "0 0 400 320" },
    stage
  );
  const handle = figure.mount({ read: { textContent: "" }, stage, svg }, value);

  return {
    destroy: () => {
      handle.destroy();
      svg.remove();
    },
  };
}
