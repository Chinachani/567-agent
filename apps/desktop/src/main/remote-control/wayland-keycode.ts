/** DOM physical codes to Linux evdev codes (the portal does not accept XKB's +8 offset). */
export function waylandKeycode(code: string): number | undefined {
	if (/^Key[A-Z]$/.test(code)) return letterCodes[code.charAt(3)];
	if (/^Digit[0-9]$/.test(code)) return code === "Digit0" ? 11 : Number(code.slice(5)) + 1;
	const fn = /^F([1-9]|1[0-2])$/.exec(code);
	if (fn) return Number(fn[1]) <= 10 ? 58 + Number(fn[1]) : 76 + Number(fn[1]);
	return namedCodes[code];
}
const letterCodes: Record<string, number> = {
	Q: 16,
	W: 17,
	E: 18,
	R: 19,
	T: 20,
	Y: 21,
	U: 22,
	I: 23,
	O: 24,
	P: 25,
	A: 30,
	S: 31,
	D: 32,
	F: 33,
	G: 34,
	H: 35,
	J: 36,
	K: 37,
	L: 38,
	Z: 44,
	X: 45,
	C: 46,
	V: 47,
	B: 48,
	N: 49,
	M: 50,
};
const namedCodes: Record<string, number> = {
	Escape: 1,
	Minus: 12,
	Equal: 13,
	Backspace: 14,
	Tab: 15,
	BracketLeft: 26,
	BracketRight: 27,
	Enter: 28,
	ControlLeft: 29,
	Semicolon: 39,
	Quote: 40,
	Backquote: 41,
	ShiftLeft: 42,
	Backslash: 43,
	Comma: 51,
	Period: 52,
	Slash: 53,
	ShiftRight: 54,
	AltLeft: 56,
	Space: 57,
	CapsLock: 58,
	NumLock: 69,
	ScrollLock: 70,
	NumpadEnter: 96,
	ControlRight: 97,
	AltRight: 100,
	Home: 102,
	ArrowUp: 103,
	PageUp: 104,
	ArrowLeft: 105,
	ArrowRight: 106,
	End: 107,
	ArrowDown: 108,
	PageDown: 109,
	Insert: 110,
	Delete: 111,
	MetaLeft: 125,
	MetaRight: 126,
};

// The phone can commit printable punctuation as text even in terminals where Ctrl+V
// is quoted-insert. Keep the restricted local screen input alphabet opt-in separate.
const punctuation = new Map<string, [number, boolean]>();
for (const [plain, shifted, key] of [
	["1", "!", "Digit1"],
	["2", "@", "Digit2"],
	["3", "#", "Digit3"],
	["4", "$", "Digit4"],
	["5", "%", "Digit5"],
	["6", "^", "Digit6"],
	["7", "&", "Digit7"],
	["8", "*", "Digit8"],
	["9", "(", "Digit9"],
	["0", ")", "Digit0"],
	["-", "_", "Minus"],
	["=", "+", "Equal"],
	["[", "{", "BracketLeft"],
	["]", "}", "BracketRight"],
	["\\", "|", "Backslash"],
	[";", ":", "Semicolon"],
	["'", '"', "Quote"],
	["`", "~", "Backquote"],
	[",", "<", "Comma"],
	[".", ">", "Period"],
	["/", "?", "Slash"],
]) {
	const code = waylandKeycode(key);
	if (code === undefined) continue;
	punctuation.set(plain, [code, false]);
	punctuation.set(shifted, [code, true]);
}

export function waylandTypingKeys(
	text: string,
	maxLength = 32,
	allowPunctuation = false,
): Array<[number, number]> | undefined {
	if (!text || text.length > maxLength || /[^ -~]/.test(text)) return undefined;
	const events: Array<[number, number]> = [];
	for (const character of text) {
		const symbol = allowPunctuation || /[0-9]/.test(character) ? punctuation.get(character) : undefined;
		const code = symbol?.[0] ?? (character === " " ? namedCodes.Space : letterCodes[character.toUpperCase()]);
		if (code === undefined) return undefined;
		const shifted = symbol?.[1] ?? /[A-Z]/.test(character);
		if (shifted) events.push([namedCodes.ShiftLeft, 1]);
		events.push([code, 1], [code, 0]);
		if (shifted) events.push([namedCodes.ShiftLeft, 0]);
	}
	return events;
}
