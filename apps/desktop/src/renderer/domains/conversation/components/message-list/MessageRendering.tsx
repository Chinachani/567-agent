import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import type { ComponentType, ReactNode } from "react";
import { useRevealAssistantReply } from "./expansionStore";
import type { ChatConversationItem } from "./types";
import type { MessageItemProps } from "./MessageItem";

export interface MessageRendering {
	/** A local display projection; the durable source is never mutated. */
	readonly project?: (message: ChatConversationItem) => ChatConversationItem;
	readonly renderers?: Partial<Record<ChatConversationItem["kind"], ComponentType<MessageItemProps>>>;
	readonly row?: ComponentType<MessageRowProps>;
}

export interface MessageRowProps {
	message: ChatConversationItem;
	isLast: boolean;
	children: ReactNode;
}

export const SearchFocusedRowContext = createContext<{ messageId: string; onFocused: () => void } | null>(null);

export function MessageRow(props: MessageRowProps) {
	const Row = useMessageRendering().row ?? DefaultMessageRow;
	return <Row {...props} />;
}

export function DefaultMessageRow({ message, isLast, children }: MessageRowProps) {
	const rowRef = useRef<HTMLDivElement>(null);
	const searchFocus = useContext(SearchFocusedRowContext);
	const revealAssistantReply = useRevealAssistantReply();
	useEffect(() => {
		if (searchFocus?.messageId !== message.id || !rowRef.current) return;
		if (message.kind === "agent") revealAssistantReply(message.id);
		rowRef.current.focus({ preventScroll: true });
		searchFocus.onFocused();
	}, [message.id, message.kind, revealAssistantReply, searchFocus]);
	return (
		<div
			ref={rowRef}
			tabIndex={-1}
			data-entry-id={message.entryId ?? message.id}
			className={`${isLast && message.kind === "user" ? "pb-9" : "pb-5"} focus-visible:rounded-lg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring`}
		>
			{children}
		</div>
	);
}

const MessageRenderingContext = createContext<MessageRendering>({});

/** Projections run in order; the later renderer for a kind (or row) wins. */
export function extendMessageRendering(base: MessageRendering, extension: MessageRendering): MessageRendering {
	const first = base.project;
	const second = extension.project;
	return {
		project: first && second ? (message) => second(first(message)) : (second ?? first),
		renderers: { ...base.renderers, ...extension.renderers },
		row: extension.row ?? base.row,
	};
}

export function MessageRenderingProvider({ value, children }: { value: MessageRendering; children: ReactNode }) {
	const inherited = useMessageRendering();
	const composed = useMemo(() => extendMessageRendering(inherited, value), [inherited, value]);
	return <MessageRenderingContext.Provider value={composed}>{children}</MessageRenderingContext.Provider>;
}

/** Install a recipe without shadowing extensions supplied by its caller. */
export function MessageRenderingDefaults({ value, children }: { value: MessageRendering; children: ReactNode }) {
	const inherited = useMessageRendering();
	const composed = useMemo(() => extendMessageRendering(value, inherited), [inherited, value]);
	return <MessageRenderingContext.Provider value={composed}>{children}</MessageRenderingContext.Provider>;
}

export function useMessageRendering(): MessageRendering {
	return useContext(MessageRenderingContext);
}
