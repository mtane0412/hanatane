/**
 * 同じ対象への処理を、1つずつ順番に実行する
 *
 * 連携・解除・同期が同じ会員に同時に走ると、解除したアカウントにロールを付け直すことがある。
 * 本番では、キーごとに1つだけ存在する Durable Object（worker.ts の ExclusiveLock）がこの順番待ちを持つ。
 */

/** 同じ key の処理が終わるのを待ってから task を実行する。task の中で同じ key を使うと止まる */
export type RunExclusive = <T>(
	key: string,
	task: () => Promise<T>,
) => Promise<T>;

export type Queue = <T>(task: () => Promise<T>) => Promise<T>;

export function createQueue(): Queue {
	let last: Promise<unknown> = Promise.resolve();
	return (task) => {
		const result = last.then(() => task());
		// 失敗は呼び出し元に伝わるので、順番待ちでは無視して次へ進む
		last = result.catch(() => {});
		return result;
	};
}
