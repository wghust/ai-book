use crate::documents::{error, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::{io::Write, path::Path};

// Only public summaries and progress messages may travel alongside the answer.
// Raw reasoning, tool payloads and login data stay out of the WebView.
#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", content = "text", rename_all = "camelCase")]
pub enum Event {
    Stage(&'static str),
    Context(String),
    Model(String),
    Retry(String),
    Summary(String),
    Note(String),
    Delta(String),
}

type Emit<'a> = dyn FnMut(Event) -> Result<()> + 'a;
pub struct Stream<'a> {
    agent: &'a str,
    cwd: &'a Path,
    prompt: &'a str,
    pub model: Option<&'a str>,
    pub reply: String,
    pub complete: bool,
    last_item: String,
    item_text: String,
    commentary: bool,
    last_summary: Option<(String, u64)>,
    summary_text: String,
}
fn field<'a>(v: &'a Value, path: &str) -> &'a str {
    v.pointer(path).and_then(Value::as_str).unwrap_or("")
}
fn send(out: &mut impl Write, msg: Value) -> Result<()> {
    let mut line = serde_json::to_vec(&msg).map_err(error)?;
    line.push(b'\n');
    out.write_all(&line).map_err(error)
}

fn failure(v: &Value, fallback: &str) -> String {
    let reason = v
        .get("message")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| v.as_str())
        .unwrap_or(fallback);
    reason.chars().take(400).collect()
}
impl<'a> Stream<'a> {
    pub fn new(agent: &'a str, cwd: &'a Path, prompt: &'a str) -> Self {
        Self {
            agent,
            cwd,
            prompt,
            model: None,
            reply: String::new(),
            complete: false,
            last_item: String::new(),
            item_text: String::new(),
            commentary: false,
            last_summary: None,
            summary_text: String::new(),
        }
    }
    pub fn initialize(&self, out: &mut impl Write) -> Result<()> {
        let client = json!({"name":"book","version":env!("CARGO_PKG_VERSION")});
        match self.agent {
            "codex" => send(
                out,
                json!({"id":1,"method":"initialize","params":{"clientInfo":client}}),
            ),
            "dsh" => send(
                out,
                json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":client}}),
            ),
            _ => Ok(()),
        }
    }
    fn start_item(&mut self, id: &str, commentary: bool) {
        self.last_item = id.to_owned();
        self.item_text.clear();
        self.commentary = commentary;
    }
    fn message(&mut self, part: &str, emit: &mut Emit) -> Result<()> {
        if part.is_empty() {
            return Ok(());
        }
        let first = self.item_text.is_empty();
        self.item_text.push_str(part);
        if self.commentary {
            if first {
                emit(Event::Stage("思考中"))?;
            }
            emit(Event::Note(if first {
                format!("\n{part}")
            } else {
                part.to_owned()
            }))
        } else {
            if first && !self.reply.is_empty() {
                self.reply.clear();
                emit(Event::Delta("\n\n".into()))?;
            }
            self.reply.push_str(part);
            emit(Event::Delta(part.to_owned()))
        }
    }
    fn codex(&mut self, v: &Value, out: &mut impl Write, emit: &mut Emit) -> Result<()> {
        let method = field(v, "/method");
        let p = &v["params"];
        let item = &p["item"];
        match (method, v["id"].as_i64()) {
            ("", Some(1)) => {
                emit(Event::Stage("正在建立会话"))?;
                send(out, json!({"method":"initialized"}))?;
                let mut params = json!({"cwd":self.cwd,"ephemeral":true,"sandbox":"read-only","approvalPolicy":"never"});
                if let Some(model) = self.model {
                    params["model"] = json!(model)
                }
                send(out, json!({"id":2,"method":"thread/start","params":params}))?;
            }
            ("", Some(2)) => {
                let thread = field(v, "/result/thread/id");
                if thread.is_empty() {
                    return Err("Codex 没有返回会话 ID".into());
                }
                let model = field(v, "/result/model");
                let effort = field(v, "/result/reasoningEffort");
                if !model.is_empty() {
                    emit(Event::Model(if effort.is_empty() {
                        model.to_owned()
                    } else {
                        format!("{model} · {effort}")
                    }))?;
                }
                emit(Event::Stage("正在发送文稿"))?;
                send(
                    out,
                    json!({"id":3,"method":"turn/start","params":{"threadId":thread,"summary":"auto","input":[{"type":"text","text":self.prompt}]}}),
                )?;
            }
            ("", Some(3)) | ("turn/started", _) => emit(Event::Stage("等待模型响应"))?,
            ("error", _) => {
                let reason = failure(&p["error"], "请求失败，请检查网络、模型和登录状态");
                if p["willRetry"] == true {
                    emit(Event::Retry(reason))?;
                } else {
                    return Err(format!("Codex：{reason}"));
                }
            }
            ("item/started", _) if item["type"] == "agentMessage" => {
                self.start_item(field(item, "/id"), item["phase"] == "commentary");
            }
            ("item/started", _) if item["type"] == "reasoning" => emit(Event::Stage("思考中"))?,
            ("item/completed", _) if item["type"] == "userMessage" => emit(Event::Stage("思考中"))?,
            ("item/reasoning/summaryTextDelta", _) => {
                let id = field(p, "/itemId").to_string();
                let index = p["summaryIndex"].as_u64().unwrap_or(0);
                let key = (id, index);
                let text = field(p, "/delta");
                if !text.is_empty() {
                    let new_part = self.last_summary.as_ref() != Some(&key);
                    if new_part {
                        self.summary_text.clear();
                        self.last_summary = Some(key);
                    }
                    self.summary_text.push_str(text);
                    emit(Event::Summary(if new_part {
                        format!("\n{text}")
                    } else {
                        text.to_owned()
                    }))?;
                }
            }
            ("item/completed", _) if item["type"] == "reasoning" => {
                // Some servers only return summaries on completion, some return both.
                if let Some(parts) = item["summary"].as_array() {
                    for (i, part) in parts.iter().enumerate() {
                        let Some(text) = part.as_str().filter(|text| !text.is_empty()) else {
                            continue;
                        };
                        if let Some((id, index)) = &self.last_summary {
                            if id == field(item, "/id") && i as u64 <= *index {
                                if i as u64 == *index {
                                    if let Some(tail) = text
                                        .strip_prefix(&self.summary_text)
                                        .filter(|s| !s.is_empty())
                                    {
                                        emit(Event::Summary(tail.to_string()))?;
                                    }
                                }
                                continue;
                            }
                        }
                        emit(Event::Summary(format!("\n{text}")))?;
                    }
                }
            }
            ("item/agentMessage/delta", _) => {
                let id = field(p, "/itemId");
                if !id.is_empty() && self.last_item != id {
                    self.start_item(id, false);
                }
                self.message(field(p, "/delta"), emit)?;
            }
            ("item/completed", _) if item["type"] == "agentMessage" => {
                let id = field(item, "/id");
                if !id.is_empty() && self.last_item != id {
                    self.start_item(id, item["phase"] == "commentary");
                }
                let text = field(item, "/text");
                if item["phase"] == "commentary" {
                    self.commentary = true;
                }
                if let Some(tail) = text.strip_prefix(&self.item_text) {
                    self.message(tail, emit)?;
                }
                if !self.commentary && !text.is_empty() {
                    self.reply = text.to_owned();
                }
            }
            ("turn/completed", _) => {
                if p["turn"]["status"] != "completed" {
                    return Err(format!(
                        "Codex 未完成：{}",
                        failure(&p["turn"]["error"], "请求中断，请重试")
                    ));
                }
                if self.reply.is_empty() {
                    if let Some(item) = p["turn"]["items"].as_array().and_then(|items| {
                        items.iter().rev().find(|item| {
                            item["type"] == "agentMessage" && item["phase"] != "commentary"
                        })
                    }) {
                        self.reply = field(item, "/text").to_owned();
                    }
                }
                self.complete = true;
            }
            _ if !method.is_empty() && !v["id"].is_null() => send(
                out,
                json!({"id":v["id"],"error":{"code":-32601,"message":"Book does not provide this tool"}}),
            )?,
            _ => {}
        }
        Ok(())
    }
    pub fn event(&mut self, v: &Value, out: &mut impl Write, emit: &mut Emit) -> Result<()> {
        if !v["error"].is_null() && v.get("id").is_some() {
            return Err(format!("运行器：{}", failure(&v["error"], "请求失败")));
        }
        let method = field(v, "/method");
        match self.agent {
            "claude" => match field(v, "/type") {
                "system" if v["subtype"] == "init" => {
                    if let Some(model) = v["model"].as_str() {
                        emit(Event::Model(model.to_owned()))?;
                    }
                    emit(Event::Stage("等待模型响应"))?;
                }
                "system" if v["subtype"] == "api_retry" => {
                    emit(Event::Retry("Claude Code 正在重新连接".into()))?
                }
                "stream_event"
                    if field(v, "/event/content_block/type") == "thinking"
                        || field(v, "/event/type") == "message_start" =>
                {
                    emit(Event::Stage("思考中"))?
                }
                "stream_event" if field(v, "/event/delta/type") == "text_delta" => {
                    self.message(field(v, "/event/delta/text"), emit)?;
                }
                "result" => {
                    if v["is_error"] == true || field(v, "/subtype") != "success" {
                        let error = v["errors"].get(0).unwrap_or(&v["result"]);
                        return Err(format!(
                            "Claude Code：{}",
                            failure(error, "生成失败，请检查登录和模型权限")
                        ));
                    }
                    if !field(v, "/result").is_empty() {
                        self.reply = field(v, "/result").to_owned();
                    }
                    self.complete = true;
                }
                _ => {}
            },
            "codex" => return self.codex(v, out, emit),
            "dsh" => match (method, v["id"].as_i64()) {
                ("", Some(1)) => {
                    emit(Event::Stage("正在建立会话"))?;
                    send(
                        out,
                        json!({"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":self.cwd,"mcpServers":[]}}),
                    )?;
                }
                ("", Some(2)) => {
                    let session = field(v, "/result/sessionId");
                    if session.is_empty() {
                        return Err("DeepSeek 没有返回会话 ID".into());
                    }
                    emit(Event::Stage("等待模型响应"))?;
                    send(
                        out,
                        json!({"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"sessionId":session,"prompt":[{"type":"text","text":self.prompt}]}}),
                    )?;
                }
                ("", Some(3)) => {
                    if field(v, "/result/stopReason") != "end_turn" {
                        return Err(format!(
                            "DeepSeek 未完成：{}",
                            field(v, "/result/stopReason")
                        ));
                    }
                    self.complete = true;
                }
                ("session/update", _)
                    if field(v, "/params/update/sessionUpdate") == "agent_thought_chunk" =>
                {
                    if self.last_item.is_empty() {
                        self.last_item = "thinking".into();
                        emit(Event::Stage("思考中"))?;
                    }
                }
                ("session/update", _)
                    if field(v, "/params/update/sessionUpdate") == "agent_message_chunk"
                        && field(v, "/params/update/content/type") == "text" =>
                {
                    self.message(field(v, "/params/update/content/text"), emit)?;
                }
                ("session/request_permission", _) => send(
                    out,
                    json!({"jsonrpc":"2.0","id":v["id"],"result":{"outcome":{"outcome":"cancelled"}}}),
                )?,
                (_, Some(_)) if !method.is_empty() => send(
                    out,
                    json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"Unsupported client request"}}),
                )?,
                _ => {}
            },
            _ => return Err("未知运行器".into()),
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn codex_thread_uses_selected_model() {
        let mut stream = Stream::new("codex", Path::new("/tmp"), "test");
        stream.model = Some("model-a");
        let mut wire = vec![];
        stream
            .event(&json!({"id":1,"result":{}}), &mut wire, &mut |_| Ok(()))
            .unwrap();
        let msg: Value =
            serde_json::from_str(std::str::from_utf8(&wire).unwrap().lines().last().unwrap())
                .unwrap();
        assert_eq!(msg["params"]["model"], "model-a");
    }

    #[test]
    fn adapters_deliver_text_before_the_terminal_event() {
        let frames = [
            (
                "codex",
                vec![
                    json!({"method":"item/agentMessage/delta","params":{"itemId":"a","delta":"书"}}),
                    json!({"method":"item/completed","params":{"item":{"type":"agentMessage","text":"书"}}}),
                    json!({"method":"turn/completed","params":{"turn":{"status":"completed"}}}),
                ],
            ),
            (
                "claude",
                vec![
                    json!({"type":"stream_event","event":{"delta":{"type":"text_delta","text":"书"}}}),
                    json!({"type":"result","subtype":"success","result":"书"}),
                ],
            ),
            (
                "dsh",
                vec![
                    json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"书"}}}}),
                    json!({"id":3,"result":{"stopReason":"end_turn"}}),
                ],
            ),
        ];
        for (agent, events) in frames {
            let mut stream = Stream::new(agent, Path::new("/tmp"), "写作");
            let mut seen = String::new();
            for (i, event) in events.iter().enumerate() {
                stream
                    .event(event, &mut Vec::new(), &mut |part| {
                        if let Event::Delta(ref text) = part {
                            seen.push_str(text);
                        }
                        Ok(())
                    })
                    .unwrap();
                if i == 0 {
                    assert_eq!(seen, "书");
                    assert!(!stream.complete);
                }
            }
            assert!(stream.complete);
            assert_eq!(stream.reply, "书");
        }
    }
}

#[cfg(test)]
mod progress_tests {
    use super::*;

    #[test]
    fn codex_summary_and_commentary_stay_out_of_the_manuscript() {
        let mut stream = Stream::new("codex", Path::new("/tmp"), "临时剧本");
        let mut events = Vec::new();
        let mut wire = vec![];
        let frames = [
            json!({"id":2,"result":{"thread":{"id":"t"},"model":"writing","reasoningEffort":"medium"}}),
            json!({"method":"turn/started"}),
            json!({"method":"item/started","params":{"item":{"type":"reasoning","id":"r"}}}),
            json!({"method":"item/reasoning/textDelta","params":{"delta":"hidden"}}),
            json!({"method":"item/reasoning/summaryTextDelta","params":{"itemId":"r","delta":"对照"}}),
            json!({"method":"item/completed","params":{"item":{"type":"reasoning","id":"r","summary":["对照时间线","检查动机"],"content":["hidden"]}}}),
            json!({"method":"item/started","params":{"item":{"type":"agentMessage","id":"p","phase":"commentary"}}}),
            json!({"method":"item/agentMessage/delta","params":{"itemId":"p","delta":"正在看第二幕"}}),
            json!({"method":"item/completed","params":{"item":{"type":"agentMessage","id":"p","text":"正在看第二幕","phase":"commentary"}}}),
            json!({"method":"item/started","params":{"item":{"type":"agentMessage","id":"a","phase":"final_answer"}}}),
            json!({"method":"item/agentMessage/delta","params":{"itemId":"a","delta":"红色"}}),
            json!({"method":"item/completed","params":{"item":{"type":"agentMessage","id":"a","text":"红色纸船"}}}),
            json!({"method":"turn/completed","params":{"turn":{"status":"completed"}}}),
        ];
        for v in frames {
            stream
                .event(&v, &mut wire, &mut |e| {
                    events.push(e);
                    Ok(())
                })
                .unwrap();
        }
        let req: Value = serde_json::from_slice(&wire).unwrap();
        assert_eq!(req["params"]["summary"], "auto");
        assert!(stream.complete);
        assert_eq!(stream.reply, "红色纸船");
        assert!(events.contains(&Event::Stage("思考中")));
        assert!(events.contains(&Event::Model("writing · medium".into())));
        assert!(!serde_json::to_string(&events).unwrap().contains("hidden"));
        let mut text = String::new();
        let mut summary = String::new();
        let mut note = String::new();
        for event in events {
            match event {
                Event::Delta(s) => text.push_str(&s),
                Event::Note(s) => note.push_str(&s),
                Event::Summary(s) => summary.push_str(&s),
                _ => {}
            }
        }
        assert_eq!(text, stream.reply);
        assert_eq!(summary.trim(), "对照时间线\n检查动机");
        assert_eq!(note.trim(), "正在看第二幕");
    }

    #[test]
    fn codex_retry_is_visible_and_non_retrying_error_is_terminal_even_without_turn_completed() {
        let mut stream = Stream::new("codex", Path::new("/tmp"), "test");
        let mut events = vec![];
        for retry in [true, false] {
            let result = stream.event(&json!({"method":"error","params":{"willRetry":retry,"error":{"message":"连接断开"}}}),&mut vec![], &mut |e| {events.push(e); Ok(())});
            if retry {
                result.unwrap()
            } else {
                assert!(result.unwrap_err().contains("连接断开"));
            }
        }
        assert_eq!(events, vec![Event::Retry("连接断开".to_string())]);
    }

    #[test]
    fn streamed_only_and_final_only_both_produce_live_text() {
        for frame in [
            json!({"method":"item/agentMessage/delta","params":{"itemId":"a","delta":"完成"}}),
            json!({"method":"item/completed","params":{"item":{"type":"agentMessage","text":"完成"}}}),
        ] {
            let mut stream = Stream::new("codex", Path::new("/tmp"), "test");
            let mut seen = vec![];
            stream
                .event(&frame, &mut vec![], &mut |e| {
                    seen.push(e);
                    Ok(())
                })
                .unwrap();
            assert_eq!(seen, vec![Event::Delta("完成".into())]);
            assert_eq!(stream.reply, "完成");
        }
    }
}
