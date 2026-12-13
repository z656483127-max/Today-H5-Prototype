// Loopback fixture for tomorrow.spec.cjs. No upstream calls or prompt logging.
const http = require('node:http');

function reply({ messages = [], tools = [], response_format }) {
  const text = messages.findLast(m => m.role === 'user')?.content || '';
  const done = messages.at(-1)?.role === 'tool';
  const ppt = /三页产品评审 PPT/.test(text);
  const edit = /生成文档《评审草案/.test(text);
  const message = { role: 'assistant', content: '已收到' };
  if (response_format) message.content = '{}';
  else if ((ppt || edit) && !done && tools.some(t => t.function?.name === 'generate_document')) {
    const args = ppt ? {
      format: 'pptx', title: '产品评审',
      markdown: '# 产品评审\n## 目标\n明确需求\n## 案例\n对比案例\n## 计划\n确认排期',
    } : {
      format: 'docx', title: text.match(/《(.+?)》/)?.[1],
      docId: text.match(/docId=([\w-]+)/)?.[1], markdown: '# 产品评审\n下周准备材料。',
    };
    message.content = '';
    message.tool_calls = [{
      id: 'fixture-' + Date.now(), type: 'function',
      function: { name: 'generate_document', arguments: JSON.stringify(args) },
    }];
  } else if (done) message.content = '文件已生成。';
  else if (/准备下周产品评审/.test(text)) message.content = '整理需求，确认排期。';
  return message;
}

http.createServer(async (req, res) => {
  try {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const message = reply(JSON.parse(raw));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      model: 'local-test',
      choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 20, total_tokens: 40 },
    }));
  } catch {
    res.writeHead(400);
    res.end('{}');
  }
}).listen(3920, '127.0.0.1');
