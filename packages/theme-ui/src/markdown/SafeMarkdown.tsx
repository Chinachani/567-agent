import { Component } from "react";
import ReactMarkdown from "react-markdown";
import type { Options } from "react-markdown";

interface Props extends Options {
	children: string;
	live?: boolean;
	source?: string;
}

interface State {
	failed: boolean;
	text: string;
	live?: boolean;
}

/** Isolate one document without remounting its rendered code blocks on each streaming update. */
export class SafeMarkdown extends Component<Props, State> {
	state: State = { failed: false, text: this.props.children, live: this.props.live };

	static getDerivedStateFromProps(props: Props, state: State): State | null {
		if (state.text === props.children && state.live === props.live) return null;
		return { failed: false, text: props.children, live: props.live };
	}

	static getDerivedStateFromError() {
		return { failed: true };
	}

	render() {
		const { children, source, live, ...options } = this.props;
		if (this.state.failed) {
			return <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{source ?? children}</div>;
		}
		return <ReactMarkdown {...options}>{children}</ReactMarkdown>;
	}
}
