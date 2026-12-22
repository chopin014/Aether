import type { PictureClick, PictureTarget } from "./last-screen.js";

/** Colours of the window's buttons, as `#rrggbb` or `rgb(r, g, b)`. */
export interface WindowButtonColors {
    color: string;
    symbolColor: string;
}

/** The buttons from left to right. The one that maximizes also restores. */
const BUTTONS = ["minimize", "maximize", "close"] as const;
export type WindowButton = (typeof BUTTONS)[number];

/** What begins the description of a button in a picture's targets. The page's own never begin like this. */
const WINDOW_BUTTON = "window ";

/** The size of one of the three buttons, without the display's scale. */
const BUTTON_WIDTH = 46;
/** The size of the symbol in the middle of it. */
const SYMBOL_SIZE = 10;
/** The radius of the corners of the symbols' squares, for lines of one pixel. */
const ROUNDNESS = 2;
/** How many parts of a pixel are looked at, in each direction, to know how much of it a symbol covers. */
const SAMPLES = 8;

/** Whether a place in a symbol is painted. Places are in pixels from the symbol's top left corner. */
type Shape = (x: number, y: number) => boolean;

function parseColor(color: string): [blue: number, green: number, red: number] {
    const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color);
    const [red, green, blue] = hex
        ? hex.slice(1).map((channel) => Number.parseInt(channel, 16))
        : (color.match(/\d+/g) ?? []).map(Number);
    return [blue, green, red];
}

/** Inside a square with round corners. */
function inRoundSquare(x: number, y: number, left: number, top: number, size: number, radius: number): boolean {
    const [fromLeft, fromTop] = [x - left, y - top];
    if (fromLeft < 0 || fromTop < 0 || fromLeft > size || fromTop > size) return false;
    const dx = Math.max(radius - fromLeft, fromLeft - (size - radius), 0);
    const dy = Math.max(radius - fromTop, fromTop - (size - radius), 0);
    return dx * dx + dy * dy <= radius * radius;
}

/** The outline of a square with round corners. */
function squareOutline(left: number, top: number, size: number, radius: number, line: number): Shape {
    return (x, y) =>
        inRoundSquare(x, y, left, top, size, radius) &&
        !inRoundSquare(x, y, left + line, top + line, size - 2 * line, Math.max(0, radius - line));
}

/** What Chromium draws on the buttons of Windows 11, for symbols of `size` pixels with lines of `line` pixels. */
function symbols(size: number, line: number, maximized: boolean): Shape[] {
    const middle = Math.round((size - line) / 2);
    const radius = ROUNDNESS * line;
    const minimize: Shape = (_x, y) => y >= middle && y < middle + line;
    // In pixels, the lines of the cross are always a whole pixel or none.
    const cross: Shape = (x, y) => {
        const [column, row] = [Math.floor(x), Math.floor(y)];
        return Math.abs(column - row) < line || Math.abs(size - 1 - column - row) < line;
    };
    if (!maximized) return [minimize, squareOutline(0, 0, size, radius, line), cross];
    const offset = 2 * line;
    const front = squareOutline(0, offset, size - offset, radius, line);
    const back = squareOutline(offset, 0, size - offset, radius + line, line);
    const inFront: Shape = (x, y) => x < size - offset + line && y >= offset - line;
    return [minimize, (x, y) => front(x, y) || (back(x, y) && !inFront(x, y)), cross];
}

/**
 * Draw the window's buttons into a picture of its page. On Windows, Chromium draws them over the page, so a picture of
 * the page has none, and without them they would only appear with the app's own window.
 *
 * @param pixels - The picture's BGRA pixels, which are changed.
 * @param width - Its width in pixels.
 * @param scale - The display's scale.
 * @param height - The height of the buttons, without the display's scale.
 */
export function drawWindowButtons(
    pixels: Uint8Array,
    width: number,
    scale: number,
    height: number,
    maximized: boolean,
    colors: WindowButtonColors,
): void {
    const [background, symbolColor] = [parseColor(colors.color), parseColor(colors.symbolColor)];
    const buttonHeight = Math.round(height * scale);
    const left = width - Math.round(3 * BUTTON_WIDTH * scale);
    if (left < 0 || pixels.byteLength < width * buttonHeight * 4) return;
    const paint = (x: number, y: number, covered: number): void => {
        const at = (y * width + x) * 4;
        for (let i = 0; i < 3; i++) {
            pixels[at + i] = Math.round(background[i] + (symbolColor[i] - background[i]) * covered);
        }
        pixels[at + 3] = 255;
    };
    for (let y = 0; y < buttonHeight; y++) {
        for (let x = left; x < width; x++) paint(x, y, 0);
    }

    const size = Math.round(SYMBOL_SIZE * scale);
    const line = Math.max(1, Math.round(scale));
    const top = Math.floor((buttonHeight - size) / 2);
    symbols(size, line, maximized).forEach((shape, button) => {
        // Counted from the right, as a button need not be a whole number of pixels wide.
        const start = Math.round(width - (2.5 - button) * BUTTON_WIDTH * scale - size / 2);
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                let covered = 0;
                for (let i = 0; i < SAMPLES * SAMPLES; i++) {
                    const inX = x + ((i % SAMPLES) + 0.5) / SAMPLES;
                    const inY = y + (Math.floor(i / SAMPLES) + 0.5) / SAMPLES;
                    if (shape(inX, inY)) covered++;
                }
                paint(start + x, top + y, covered / (SAMPLES * SAMPLES));
            }
        }
    });
}

/**
 * The targets of the buttons that {@link drawWindowButtons} drew, with the same parameters. The page knows nothing of
 * them, so the app itself carries out clicks on them.
 */
export function windowButtonTargets(width: number, scale: number, height: number): PictureTarget[] {
    const size = BUTTON_WIDTH * scale;
    return BUTTONS.map((button, i) => [width - (3 - i) * size, 0, size, height * scale, WINDOW_BUTTON + button]);
}

/** Tell a picture's window buttons from what is in its page. */
export function isWindowButton([, , , , what]: PictureTarget): boolean {
    return what.startsWith(WINDOW_BUTTON);
}

/** The window's button that was clicked in a picture, if it was one. */
export function windowButtonAt(targets: PictureTarget[], { x, y }: PictureClick): WindowButton | undefined {
    const found = targets.find(
        (target) =>
            isWindowButton(target) &&
            x >= target[0] &&
            y >= target[1] &&
            x < target[0] + target[2] &&
            y < target[1] + target[3],
    );
    return BUTTONS.find((button) => found?.[4] === WINDOW_BUTTON + button);
}
