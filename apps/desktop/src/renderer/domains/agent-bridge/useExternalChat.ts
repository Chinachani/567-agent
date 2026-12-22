import type { AgentHistoryMessage, AgentSessionHistory } from "@567agent/agent-bridge";
import { type ExternalSession, rememberExternalSession } from "@shared/agent-bridge/external-project";
import { waitForCommittedPaint } from "@shared/lib/committed-paint";
import { externalAgentModelKey, externalAgentModelsAtom, externalAgentReasoningAtom } from "@shared/store/atoms";
import { atom, useAtomValue, useStore } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DesktopAgentChatStatus, DesktopAgentDelivery } from "@/shared/agent-bridge-ipc";
import { chatMessages } from "./chat-messages";
import { errorText, isActive } from "./delivery-state";
import { useExternalAgentPermission } from "./useExternalAgentPermission";

// Retain the request identity across navigation. Editing even identical text creates a new draft.
interface Draft {
	text: string;
	requestId?: string;
	settled?: Promise<void>;
}

const drafts = atom(new Map<string, Draft>());
const emptyMessages: readonly AgentHistoryMessage[] = [];

function clearDeliveredDraft(store: ReturnType<typeof useStore>, targetId: string, delivery: DesktopAgentDelivery) {
	if (delivery.status !== "completed" && delivery.status !== "unconfirmed") return;
	store.set(drafts, (previous) => {
		if (previous.get(targetId)?.requestId !== delivery.requestId) return previous;
		const next = new Map(previous);
		next.delete(targetId);
		return next;
	});
}

export function useExternalChat(target: ExternalSession) {
	const { t } = useTranslation("project");
	const { scope, session, targetId } = target;
	const { selectionId } = session;
	const api = window.agent567.agentBridge;
	const store = useStore();
	const modelKey = useMemo(() => externalAgentModelKey(scope, session.displayId), [scope, session.displayId]);
	const externalAgentModels = useAtomValue(externalAgentModelsAtom);
	const permission = useExternalAgentPermission("agentBridgeSendEnabled");
	const readOnly = session.readOnly || session.historyOnly || session.sendable === false;
	const draftAtom = useMemo(() => atom((get) => get(drafts).get(targetId)), [targetId]);
	const savedDraft = useAtomValue(draftAtom);
	const [history, setHistory] = useState<AgentSessionHistory>();
	const [turn, setTurn] = useState<DesktopAgentChatStatus | null>();
	const [checkedId, setCheckedId] = useState<string>();
	const [error, setError] = useState<string>();
	const [loadedRevision, setLoadedRevision] = useState<number>();
	const legacyModelKey = externalAgentModelKey(scope, selectionId);
	const selectedModel =
		(Object.hasOwn(externalAgentModels, modelKey)
			? externalAgentModels[modelKey]
			: externalAgentModels[legacyModelKey]) ?? undefined;
	const effectiveModel = selectedModel ?? turn?.delivery.model ?? history?.model ?? session.model;
	const reasoningKey = JSON.stringify([modelKey, effectiveModel ?? ""]);
	const reasoningChoices = useAtomValue(externalAgentReasoningAtom);
	const reasoningEffort = reasoningChoices[reasoningKey] ?? undefined;
	function selectReasoning(effort?: string) {
		store.set(externalAgentReasoningAtom, { key: reasoningKey, effort });
	}
	const [sending, setSending] = useState(false);
	const [checking, setChecking] = useState(false);
	const [revision, setRevision] = useState(0);
	const loading = loadedRevision !== revision;
	const [sentHere, setSentHere] = useState(false);
	const [paused, setPaused] = useState(false);
	const pending = useRef<string | undefined>(undefined);
	const mounted = useRef(false);
	const delivery = turn?.delivery;
	const active = isActive(delivery);
	const sent = !!delivery && savedDraft?.requestId === delivery.requestId;
	const draft =
		sent && (active || delivery.status === "completed" || delivery.status === "unconfirmed")
			? ""
			: (savedDraft?.text ?? "");
	const needsCheck = delivery?.status === "unconfirmed" && !delivery.codexTurnInProgress;
	const checked = !!delivery && delivery.requestId === checkedId;
	const busy = sending || loading || checking || active || delivery?.codexTurnInProgress === true;
	const canSend =
		!readOnly &&
		permission.enabled === true &&
		!permission.saving &&
		!busy &&
		!paused &&
		turn !== undefined &&
		(!needsCheck || checked) &&
		!!draft.trim();
	const messages = useMemo(
		() => chatMessages(history?.messages ?? emptyMessages, turn, sentHere),
		[history, turn, sentHere],
	);

	function edit(value: string, requestId?: string, settled?: Promise<void>) {
		store.set(drafts, (previous) => {
			const next = new Map(previous);
			if (value) next.set(targetId, { text: value, requestId, settled });
			else next.delete(targetId);
			return next;
		});
	}

	function selectModel(model?: string) {
		store.set(externalAgentModelsAtom, { key: modelKey, model });
	}

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	useEffect(() => {
		let current = true;
		setLoadedRevision(undefined);
		setError(undefined);
		async function load() {
			await waitForCommittedPaint();
			if (!current) return;
			// A previous view may still be waiting for the initial IPC receipt.
			const saved = store.get(draftAtom);
			if (!readOnly && saved?.settled) await saved.settled;
			if (!current) return;
			const requestId = readOnly ? undefined : (pending.current ?? saved?.requestId);
			const [record, status] = await Promise.allSettled([
				api.history(scope, selectionId),
				readOnly ? Promise.resolve(null) : api.chatStatus(scope, selectionId, requestId),
			]);
			if (!current) return;
			if (record.status === "fulfilled") setHistory(record.value);
			else setError(errorText(record.reason));
			if (status.status === "fulfilled") {
				let latest = status.value;
				if (requestId && !isActive(latest?.delivery)) {
					// A newer turn can supersede the one being reconciled while this tab is away.
					latest = await api.chatStatus(scope, selectionId);
					if (!current) return;
					if (status.value?.delivery.requestId === requestId) {
						clearDeliveredDraft(store, targetId, status.value.delivery);
						latest ??= status.value;
					} else if (latest?.delivery.requestId !== requestId) {
						setError(t("bridge.deliveryMissing"));
					}
				}
				setTurn(latest);
				setPaused(false);
				setSentHere(false);
				pending.current = undefined;
			} else {
				setError(errorText(status.reason));
				setPaused(true);
			}
		}
		void load()
			.catch((failure) => {
				if (current) {
					setError(errorText(failure));
					setPaused(true);
				}
			})
			.finally(() => {
				if (current) setLoadedRevision(revision);
			});
		return () => {
			current = false;
		};
	}, [api, draftAtom, readOnly, revision, scope, selectionId, store, t, targetId]);

	useEffect(() => {
		if (!turn || !active || paused || loading || readOnly) return;
		const { requestId } = turn.delivery;
		let current = true;
		const timer = setTimeout(async () => {
			try {
				const next = await api.chatStatus(scope, selectionId, requestId);
				if (!current) return;
				if (!next || next.delivery.requestId !== requestId) throw new Error(t("bridge.deliveryMissing"));
				setTurn(next);
			} catch (failure) {
				if (current) {
					setError(errorText(failure));
					setPaused(true);
				}
			}
		}, 400);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [active, api, loading, paused, readOnly, scope, selectionId, t, turn]);

	async function send() {
		if (!canSend || pending.current) return;
		const prompt = draft.trim();
		const requestId = globalThis.crypto.randomUUID();
		pending.current = requestId;
		let finish!: () => void;
		const settled = new Promise<void>((resolve) => {
			finish = resolve;
		});
		edit(draft, requestId, settled);
		setSending(true);
		setError(undefined);
		function accepted(result: DesktopAgentDelivery) {
			pending.current = undefined;
			if (!mounted.current) return;
			setHistory({
				...history,
				externalSessionId: history?.externalSessionId ?? session.displayId,
				cwd: history?.cwd ?? scope.project,
				truncated: Boolean(history?.truncated || turn?.truncated),
				messages,
				model: result.model ?? history?.model,
			});
			setSentHere(true);
			setTurn({ delivery: result, messages: [], truncated: false });
			setCheckedId(undefined);
			rememberExternalSession(store, { ...target, session: { ...session, updatedAt: result.updatedAt } });
		}
		try {
			const result = await api.send({
				scope,
				selectionId,
				targetId,
				requestId,
				prompt,
				...(selectedModel && { model: selectedModel }),
				...(reasoningEffort && { reasoningEffort }),
				expectedStateRevision: delivery?.stateRevision,
				checkedUnconfirmedRequestId: needsCheck && checked ? checkedId : undefined,
			});
			accepted(result);
		} catch (failure) {
			try {
				const recovered = await api.chatStatus(scope, selectionId, requestId);
				if (recovered?.delivery.requestId === requestId) {
					accepted(recovered.delivery);
					if (mounted.current) setTurn(recovered);
				} else {
					pending.current = undefined;
					if (mounted.current) setError(errorText(failure));
				}
			} catch {
				if (mounted.current) {
					setPaused(true);
					setError(errorText(failure));
				}
			}
		} finally {
			finish();
			if (mounted.current) setSending(false);
		}
	}

	useEffect(() => {
		if (delivery) clearDeliveredDraft(store, targetId, delivery);
	}, [delivery, store, targetId]);

	async function checkAcp() {
		if (!delivery || !needsCheck || checking || readOnly) return;
		setChecking(true);
		setError(undefined);
		try {
			await waitForCommittedPaint();
			const result = await api.checkAcpDelivery(scope, selectionId, delivery.requestId);
			if (result.history) {
				setHistory(result.history);
				setSentHere(false);
			}
			setTurn((previous) => previous && { ...previous, delivery: result.delivery });
			setCheckedId(undefined);
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setChecking(false);
		}
	}

	return {
		permission,
		sentHere,
		selectedModel,
		selectModel,
		effectiveModel,
		reasoningEffort,
		selectReasoning,
		readOnly,
		busy,
		active,
		loading,
		sending,
		checking,
		error,
		paused,
		turn,
		delivery,
		messages,
		history,
		draft,
		edit,
		send,
		canSend,
		needsCheck,
		checked,
		checkAcp,
		setChecked: (value: boolean) => setCheckedId(value ? delivery?.requestId : undefined),
		reload: () => setRevision((value) => value + 1),
	};
}
