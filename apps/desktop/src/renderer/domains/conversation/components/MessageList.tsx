import { PerfSessionSwitchProfiler } from "@shared/lib/perf-session-switch-profiler";
import { activeSessionAtom } from "@shared/store/atoms";
import { RendererMarkdownScope } from "@shared/components/RendererMarkdownScope";
import { useRendererMarkdownModel } from "@shared/hooks/useRendererMarkdownModel";
import { useMarkdownLabels } from "@shared/hooks/useMarkdownLabels";
import { useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import { useMemo } from "react";
import { MessageCardsScope } from "../hooks/useMessageCardsHostModel";
import { useMessageListModel } from "../hooks/useMessageListModel";
import { useMessageListScrollModel } from "../hooks/useMessageListScrollModel";
import { useProgressiveMessageViewport } from "../hooks/useProgressiveMessageViewport";
import { useSessionSearchFocus } from "../hooks/useSessionSearchFocus";
import { MessageListView, ExportMessageList } from "./message-list/MessageListView";
import { SearchFocusedRowContext } from "./message-list/MessageRendering";
import type { MessageListProps } from "./message-list/types";
import { MessageExpansionScope } from "./message-list/expansionStore";
import { SubagentCardsScope } from "./message-list/SubagentCardsScope";

export { ExportMessageList };

const INITIAL_DERIVATION_MESSAGE_COUNT = 4;

const activeRuntimeIdAtom = selectAtom(activeSessionAtom, (session) => session?.runtimeId ?? null);
const activeSessionPathAtom = selectAtom(activeSessionAtom, (session) => session?.sessionPath ?? null);

export function MessageList(props: MessageListProps): JSX.Element {
	const activeRuntimeId = useAtomValue(activeRuntimeIdAtom);
	const activeSessionPath = useAtomValue(activeSessionPathAtom);
	const subagentSessionId = props.sessionId && props.sessionId === activeSessionPath ? activeRuntimeId : null;
	const baseMarkdown = useRendererMarkdownModel(props.workspace.cwd, true, props.workspace.id);
	const labels = useMarkdownLabels("conversation");
	const markdown = useMemo(() => ({ ...baseMarkdown, labels }), [baseMarkdown, labels]);
	const search = useSessionSearchFocus(props.messages, props.sessionId, props.searchFocusRuntimeId);
	const scroll = useMessageListScrollModel({
		isStreaming: props.isStreaming,
		messages: props.messages,
		sessionId: props.sessionId,
		initialTargetKey: search.targetKey ?? props.initialTargetKey,
		onInitialTargetHandled: search.targetKey ? search.onScrollDispatched : props.onInitialTargetHandled,
	});
	const viewportPhase = useProgressiveMessageViewport(props.sessionId ?? null, props.messages.length > 0);
	const derivationMessages = useMemo(
		() => (viewportPhase === "initial" ? props.messages.slice(-INITIAL_DERIVATION_MESSAGE_COUNT) : props.messages),
		[props.messages, viewportPhase],
	);
	const model = useMessageListModel(props, scroll, derivationMessages);
	return (
		<RendererMarkdownScope value={markdown}>
			<SubagentCardsScope sessionId={subagentSessionId}>
				<MessageCardsScope scope={props.sessionId ?? null} messages={derivationMessages}>
					<MessageExpansionScope scope={props.sessionId ?? null}>
						<SearchFocusedRowContext.Provider value={search.row}>
							<PerfSessionSwitchProfiler id={`MessageList:${viewportPhase}-viewport`}>
								<MessageListView
									model={model}
									viewportPhase={viewportPhase}
									onAbort={props.onAbort}
									sessionId={props.sessionId}
									pendingLabel={props.pendingLabel}
								>
									{props.children}
								</MessageListView>
							</PerfSessionSwitchProfiler>
						</SearchFocusedRowContext.Provider>
					</MessageExpansionScope>
				</MessageCardsScope>
			</SubagentCardsScope>
		</RendererMarkdownScope>
	);
}
