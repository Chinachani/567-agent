export const SESSION_WINDOW_CHANNELS = {
	open: "agent567:window:open-session",
	target: "agent567:window:session-target",
} as const;

export const SESSION_VIEWER_CHANNELS = {
	VIEWER_OPEN: "vetta:session:viewer-open",
	VIEWER_SUBSCRIBE: "vetta:session:viewer-subscribe",
	VIEWER_UNSUBSCRIBE: "vetta:session:viewer-unsubscribe",
	VIEWER_EVENT: "vetta:session:viewer-event",
} as const;

export interface SessionWindowTarget {
	cwd: string;
	sessionPath: string;
	mode: "interactive" | "viewer";
}
