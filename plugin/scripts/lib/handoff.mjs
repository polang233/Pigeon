// 由 core/src/lib/handoff.mts 生成，请勿直接修改。
// 只给发件人按需查阅，不拼进任务正文。接收方式以 post.mjs 的 new / send 为准。
import { agyCliBin } from './agents.mjs';
import { acpAnalysisMode, isAcp } from './acp-agents.mjs';
export const receiverId = id => id === 'deepseek' ? 'dsh' : id;
export function viaAgyCli(raw) {
    const via = raw?.agents?.antigravity?.via;
    return via === 'cli' || (via !== 'app' && !!agyCliBin());
}
// 指挥选择交付物，接收端限制优先。不从模型名称猜测工具权限或固定分工。
export const DELIVERABLES = ['concept', 'image', 'review', 'code'];
function brief(id, deliverable) {
    const textOnly = id === 'minimax' || !!acpAnalysisMode(id);
    // 能读写项目文件，但没有命令和生图工具
    if (id === 'claude' && deliverable === 'image')
        return '仅能交付画面描述或提示词，不能作为图片交付。';
    if (id === 'claude' && deliverable === 'code')
        return '给 cwd。要它改文件须传 sandbox=workspace-write，用户会在 Pigeon 里确认。它不能运行命令，测试由发起方执行。';
    switch (deliverable) {
        case 'concept':
            return '只要构思时，交代受众、情绪和硬性限制，先给两种不同方向及取舍。交给下一棒时只带选定方案与必须保留的细节。';
        case 'image':
            return textOnly ? '仅能交付画面描述或提示词，不能作为图片交付。'
                : '先核实当前会话能调用生图工具，再给选定描述、参考、尺寸、要保留的文字及透明要求。要求返回成品位置，发起方查看成图再验收。';
        case 'review':
            return id === 'minimax' ? '只核对所附片段，标出依据与未能确认的部分。'
                : '限定比较范围，要求指出位置、复现条件和影响。把主观偏好与可复现缺陷分开，发起方独立复核。';
        case 'code':
            return textOnly ? '仅能给出文字方案或代码片段，不可声称已改文件或执行测试。'
                : '界定可改文件、不可变接口和验收命令，返回改动与实际测试结果。并行任务避免写同一文件。';
        default: return '';
    }
}
export function handoff(id, raw, deliverable = '') {
    let guide;
    if (id === 'codex') {
        guide = '本机新任务给 cwd，跨设备用 loft 和目标 project。写明可改文件和验收命令。本机复审传 sandbox=read-only。要出图先确认有生图工具，给用途、参考、尺寸和透明要求，索取成品路径。';
    }
    else if (id === 'claude') {
        guide = '仅本机 Claude Code CLI。不给 cwd 时只收文字。给 cwd 可读该目录，sandbox=workspace-write 才能改文件，每次由用户确认。不能运行命令、联网或转派，不指定模型和思考强度。带目录的任务交回后可用原编号续聊。';
    }
    else if (id === 'deepseek') {
        guide = '本机 CLI 用 dsh 和 cwd。复审可指定 sandbox=read-only，给比较范围，要求按文件和行号列证据。model、effort 可选，不写用它的默认。';
    }
    else if (id === 'antigravity') {
        guide = (viaAgyCli(raw) ? '新任务走本机 agy CLI，cwd 选素材目录，需批准的操作会跳过。' : '新任务走本机应用，给文件绝对路径，工作区外可能要用户批准。')
            + '视觉方案给受众、参考与限制，要求说明构图和取舍。需要成品时先确认工具能力。续聊沿用原入口。';
    }
    else if (isAcp(id)) {
        const mode = acpAnalysisMode(id);
        guide = '本机 ACP 需单独开启，只新开一轮。给 cwd、范围和检查方法。沿用 CLI 的模型与项目权限，不传 model、effort、sandbox，不批准额外权限。'
            + (mode ? `使用 ${mode} 模式分析。适合代码审查、方案和文字答复。` : '文字要求只读不等于沙箱。');
    }
    else if (id === 'minimax') {
        guide = '本机 mmx 只发一次纯文本。给必要原文和输出格式，可拟文案或画面描述，不能读文件、用工具、出图、续聊或转派，不传 effort。';
    }
    else
        return '不支持接收任务。';
    return guide + brief(id, deliverable) + '按用户指定语言交付，未指定时沿用用户语言，保留原文、标识符和报错。';
}
