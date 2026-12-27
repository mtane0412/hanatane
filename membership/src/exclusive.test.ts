/**
 * 順番待ち（createQueue）のテスト
 */
import { expect, it } from "vitest";
import { createQueue } from "./exclusive";

it("前の処理が終わるまで、次の処理を始めない", async () => {
	const run = createQueue();
	const log: string[] = [];
	let finishFirst = () => {};
	const first = run(async () => {
		log.push("1つ目を開始");
		await new Promise<void>((resolve) => {
			finishFirst = resolve;
		});
		log.push("1つ目を終了");
	});
	const second = run(async () => {
		log.push("2つ目を開始");
	});
	await new Promise((resolve) => setTimeout(resolve, 5));
	expect(log).toEqual(["1つ目を開始"]);

	finishFirst();
	await Promise.all([first, second]);
	expect(log).toEqual(["1つ目を開始", "1つ目を終了", "2つ目を開始"]);
});

it("前の処理が失敗しても、次の処理を実行して結果を返す", async () => {
	const run = createQueue();
	const failed = run(async () => {
		throw new Error("通信エラー");
	});
	const next = run(async () => "成功");
	await expect(failed).rejects.toThrow("通信エラー");
	expect(await next).toBe("成功");
});
