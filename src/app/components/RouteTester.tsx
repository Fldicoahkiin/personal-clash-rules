import { ArrowDown, ArrowRight, Check } from "@phosphor-icons/react";
import { type CSSProperties, type FormEvent, useEffect, useReducer, useRef } from "react";

import {
  loadRulePreview,
  createRuleSet,
  matchUrl,
  type LoadedRuleSet,
  type RouteMatch,
} from "../lib/rule-matcher";
import { createRouteSteps } from "../lib/route-steps";
import { exitPath } from "../lib/policy-groups";
import { plainName, routeSections, sectionAt } from "../lib/route-sections";
import { preloadDomainShard, useRuleManifest, withDomainShard } from "../lib/rule-files";
import { sampleHosts } from "../lib/sample-hosts";
import { stationAt, type StationMatch } from "../lib/route-stations";
import { ruleTemplates, type RuleTemplateId, type RuleSelection } from "../../config/rule-templates";
import type { RulePreview } from "../../config/rule-preview";
import styles from "./RouteTester.module.css";

export function RouteTester({ selection, request = null, onMatch, onShowStation }: {
  selection?: RuleSelection;
  request?: { host: string; id: number } | null;
  onMatch?: (match: StationMatch | null) => void;
  onShowStation?: (position: number) => void;
} = {}) {
  const [state, update] = useReducer((state: TesterState, patch: Partial<TesterState>) => ({ ...state, ...patch }), {
    input: "", ip: "", processName: "", preset: "flacier", customUrl: "",
    request: null, active: false, loading: false, pendingTest: false, preview: null, ruleSets: [], result: null,
    message: "", resultVersion: 0,
  });
  const { input, ruleSets, result, message, resultVersion } = state;
  const inputRef = useRef<HTMLInputElement>(null);
  // Counts tests, edits and rule loads, so an answer that arrives after any of them is dropped.
  const turn = useRef(0);
  const manifest = useRuleManifest();
  const flacier = state.preset === "flacier";
  // Flacier previews number their rule sets by position in the Mihomo rule list; the rule set id must also
  // agree, so a page and Worker built from different rules never point at the wrong station.
  const position = flacier && result ? Number(result.ruleSetId) + 1 : NaN;
  const rule = Number.isInteger(position) ? stationAt(position)?.rules.find(item => item.position === position) : undefined;
  const station = rule && (!rule.provider || rule.provider.id === result?.ruleSetLabel) ? stationAt(position) : undefined;

  // Rule bodies load on the first test, not with the page.
  function reload(preset: RuleTemplateId, url: string, active: boolean) {
    return { preset, customUrl: url, result: null, ruleSets: [], preview: null,
      message: preset === "custom" && !url ? "填写远程规则地址后加载" : "",
      request: active && (preset !== "custom" || url) ? { preset, url } : null };
  }
  useEffect(() => {
    if (selection) update(reload(selection.preset, selection.url, state.active));
  }, [selection]);

  useEffect(() => {
    const controller = new AbortController();
    turn.current += 1;
    if (!state.request) return;
    let disposed = false;
    const timeout = window.setTimeout(() => controller.abort(), 60000);
    update({ message: "规则加载中", loading: true, result: null, ruleSets: [], preview: null });
    void loadRulePreview(state.request.preset, state.request.url, controller.signal)
      .then((loaded) => {
        if (!disposed) update({ loading: false, preview: loaded, ruleSets: loaded.ruleSets.map(rule => createRuleSet(rule, rule.content)), message: "" });
      })
      .catch((error: unknown) => {
        // A failed load leaves the test ready to retry: the next test or the reload button asks again.
        if (!disposed) update({ loading: false, pendingTest: false, message: error instanceof DOMException && error.name === "AbortError"
          ? "规则加载超时，再点一次测试重试" : `规则加载失败：${error instanceof Error ? error.message : "未知错误"}。再点一次测试重试` });
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [state.request]);

  useEffect(() => {
    if (state.pendingTest && ruleSets.length) void runTest(state.input);
  }, [ruleSets]);

  useEffect(() => {
    if (request) startTest(request.host);
  }, [request]);

  useEffect(() => {
    onMatch?.(station && result ? { position, rule: result.rule, uncertain: Boolean(result.uncertain) } : null);
  }, [station, position, result?.uncertain, resultVersion]);

  useEffect(() => {
    function focusInput(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey
        || target?.closest("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    }
    window.addEventListener("keydown", focusInput);
    return () => window.removeEventListener("keydown", focusInput);
  }, []);

  function startTest(value: string) {
    if (flacier) preloadDomainShard(value);
    if (ruleSets.length > 0) {
      void runTest(value);
      return;
    }
    if (state.preset === "custom" && !state.customUrl) {
      update({ input: value, message: "填写远程规则地址后加载" });
      return;
    }
    // While a load is running the test waits for it; otherwise a fresh request starts one, also after a failure.
    update({ input: value, result: null, active: true, pendingTest: true,
      request: state.loading && state.request ? state.request : { preset: state.preset, url: state.customUrl } });
  }

  function testRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTest(input);
  }

  // Editing an input withdraws the answer and a test still waiting for its rules; a first load carries on with the new input.
  function edit(patch: Partial<TesterState>) {
    turn.current += 1;
    update({ ...patch, result: null, pendingTest: state.pendingTest && state.loading });
  }

  async function runTest(value: string) {
    const current = turn.current += 1;
    update({ input: value, pendingTest: true });
    try {
      const loaded = await withDomainShard(value, ruleSets);
      if (current !== turn.current) return;
      // Flacier's own groups are described from the config so the result uses their display names.
      const groups = flacier ? undefined : state.preview?.groups;
      update({ input: value, pendingTest: false, result: matchUrl(value, loaded, { ip: state.ip.trim(), processName: state.processName.trim(), groups }), resultVersion: resultVersion + 1, message: "" });
    } catch (error) {
      if (current !== turn.current) return;
      update({ input: value, pendingTest: false, result: null, message: error instanceof Error ? error.message : "请输入网址或域名" });
    }
  }

  const shownResult: RouteMatch | null = result && station && rule
    ? { ...result, ruleSetLabel: rule.provider ? manifest?.get(rule.provider.id)?.label ?? rule.provider.id : "配置内规则" }
    : result;
  const steps = createRouteSteps(shownResult);

  return (
    <section className="route-section page-width" id="tester" aria-labelledby="tester-title">
      <div className="route-main">
        <div className="route-intro">
          <h2 id="tester-title">规则测试</h2>
          <p>按规则顺序模拟一次匹配，看网址会走哪一组。结果来自规则本身，不是客户端当前选的节点。</p>
        </div>

        <form className="route-form" onSubmit={testRoute}>
          <div className="route-form-row">
            <label htmlFor="route-url">测试网址</label>
            <input
              id="route-url"
              ref={inputRef}
              type="text"
              value={input}
              onChange={(event) => edit({ input: event.target.value })}
              placeholder="输入网址，看它走哪条规则"
              spellCheck="false"
              autoComplete="off"
              aria-keyshortcuts="/"
            />
            <kbd className="route-shortcut" aria-hidden="true">/</kbd>
            <button type="submit" disabled={state.pendingTest}>
              {state.pendingTest ? "加载规则" : "测试"}
              <ArrowRight aria-hidden="true" />
            </button>
          </div>

          <div className={styles.samples} aria-label="示例">
            <span>试试</span>
            {sampleHosts.map(host => (
              <button type="button" key={host} onClick={() => startTest(host)}>{host}</button>
            ))}
          </div>

          <div className={styles.environment} role="group" aria-labelledby="tester-environment">
            <p className={styles.environmentTitle} id="tester-environment">测试环境</p>
            <div className={styles.controls}>
              <label className="field"><span>规则方案</span>
                <select value={state.preset} onChange={event => {
                  const preset = event.target.value as RuleTemplateId;
                  update(reload(preset, "", state.active));
                }}>
                  {ruleTemplates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
                </select>
              </label>
              <label className="field"><span>来源应用</span><input value={state.processName} onChange={event => edit({ processName: event.target.value })} placeholder="不填就按浏览器访问" /></label>
              <label className="field"><span>目标 IP</span><input value={state.ip} onChange={event => edit({ ip: event.target.value })} placeholder="不填就只按域名判断" /></label>
              {state.preset === "custom" ? <label className="field"><span>远程规则地址</span>
                <input type="url" value={state.customUrl} placeholder="https://example.com/rules.ini" onChange={event => update({ customUrl: event.target.value, request: null, ruleSets: [], result: null, preview: null })} />
              </label> : null}
              <button type="button" className="button button-secondary" onClick={() => update({ active: true, request: { preset: state.preset, url: state.customUrl } })}>重新加载规则</button>
            </div>
            {state.preview ? <p className={styles.note}>规则快照 {state.preview.fingerprint.slice(0, 12)}。来源应用和目标 IP 只用于模拟，不会真的发起连接或 DNS 查询；需要 IP 的规则在没填 IP 时显示“无法确定”。</p> : null}
            {state.preset !== "flacier" ? <p className={styles.note}>远程方案保留它自己的分流思路，可能让国内网站直连。结果显示的是配置里的默认出口，不是你客户端当前选的节点。</p> : null}
          </div>
        </form>

        {flacier && result && station && shownResult ? (
          <SectionTrace result={shownResult} position={position} key={resultVersion} />
        ) : result ? (
        <div className="route-result" aria-live="polite" data-filled="" key={resultVersion}>
          <span className="route-line" aria-hidden="true" />
          <ol className="route-steps" aria-label="规则处理过程">
            {steps.map((step) => {
              const [ruleType, ruleValue] =
                step.kind === "rule" ? step.value.split(",", 2) : ["", ""];

              return (
                <li
                  className={`route-step route-step-${step.kind}`}
                  key={step.label}
                >
                  <div className="route-step-copy">
                    <span className="route-step-label">{step.label}</span>
                    <div className="route-step-body">
                      <strong
                        className={
                          [
                            "route-value",
                            step.machine ? "route-value-machine" : "",
                            step.kind === "rule" ? "route-value-rule" : "",
                            step.kind === "result" ? "route-value-result" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")
                        }
                        aria-label={step.value}
                      >
                        {ruleValue ? (
                          <>
                            <span>{ruleType},</span>
                            <span>{ruleValue}</span>
                          </>
                        ) : (
                          step.value
                        )}
                      </strong>
                      {step.detail || (step.kind === "rule" && step.state) ? (
                        <span className="route-step-meta">
                          {step.detail ? (
                            <small className="route-step-detail">{step.detail}</small>
                          ) : null}
                          {step.kind === "rule" && step.state ? (
                            <small
                              className={
                                step.state === "matched"
                                  ? "route-status route-status-matched"
                                  : "route-status route-status-default"
                              }
                            >
                              {step.status}
                            </small>
                          ) : null}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="route-marker-row">
                    <span
                      className={[
                        "route-marker",
                        step.state ? `route-marker-${step.state}` : "",
                      ].filter(Boolean).join(" ")}
                      aria-label={step.kind === "rule" ? `规则${step.status}` : undefined}
                      aria-hidden={step.kind !== "rule"}
                    >
                      {step.kind === "rule" && step.state === "matched" ? (
                        <Check aria-hidden="true" />
                      ) : null}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
        ) : null}

        {station && onShowStation ? (
          <button type="button" className={styles.showStation} onClick={() => onShowStation(position)}>
            在分流线路里查看第 {position} 条
            <ArrowDown aria-hidden="true" />
          </button>
        ) : null}
        {message ? <p className="route-message">{message}</p> : null}
      </div>
    </section>
  );
}

// The rule list as a tree of purpose sections: the ones passed over, then the hit and where it leads.
function SectionTrace({ result, position }: { result: RouteMatch; position: number }) {
  const hit = sectionAt(position)!;
  const passed = routeSections.slice(0, routeSections.indexOf(hit));
  const exits = result.uncertain ? [] : exitPath(result.policy).names.map(plainName);
  const missed = (section: (typeof routeSections)[number]) => section.udpOnly ? "跳过：只管 UDP"
    : section.id === "process" && result.skippedProcessRules ? "跳过：没有指定来源应用" : "不匹配";
  return (
    <ol className={styles.trace} aria-live="polite" aria-label="匹配过程">
      {passed.map((section, index) => (
        <li key={section.id} style={{ "--row": index } as CSSProperties} data-state={section.udpOnly || (section.id === "process" && result.skippedProcessRules) ? "skip" : "miss"}>
          <span className={styles.branch} aria-hidden="true">├─</span>
          <span className={styles.range}>{section.first === section.last ? `#${section.first}` : `#${section.first}-${section.last}`}</span>
          <span className={styles.name}>{section.name}</span>
          <span className={styles.leader} aria-hidden="true">{". ".repeat(80)}</span>
          <span className={styles.outcome}>{missed(section)}</span>
        </li>
      ))}
      <li style={{ "--row": passed.length } as CSSProperties} data-state={result.uncertain ? "uncertain" : "hit"}>
        <span className={styles.branch} aria-hidden="true">└─</span>
        <span className={styles.range}>#{position}</span>
        <span className={styles.name}>{hit.name}</span>
        <span className={styles.leader} aria-hidden="true">{`${"=".repeat(160)}>`}</span>
        <span className={styles.outcome}>{result.uncertain ? "无法确定" : "命中"}</span>
      </li>
      <li style={{ "--row": passed.length + 1 } as CSSProperties} data-state="detail">
        <span />
        <span className={styles.branch} aria-hidden="true">└-&gt;</span>
        <span className={styles.detail}>
          <code>{result.rule}</code>
          {result.ruleSetLabel ? <small>{result.ruleSetLabel}</small> : null}
          {result.uncertain ? <strong>{result.uncertain}</strong> : <strong>{exits.join(" → ")}</strong>}
        </span>
      </li>
    </ol>
  );
}

type TesterState = {
  input: string; ip: string; processName: string; preset: RuleTemplateId; customUrl: string;
  request: { preset: RuleTemplateId; url: string } | null;
  active: boolean; loading: boolean; pendingTest: boolean;
  preview: RulePreview | null; ruleSets: LoadedRuleSet[]; result: RouteMatch | null;
  message: string; resultVersion: number;
};
