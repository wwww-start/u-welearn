// 学习通式假页面构造器（供 tests/*.cjs 复用）
//
// 结构与真实 DOM 对齐（来自 2026-11-02 doHomeWorkNew 实测采集）：
//   div.TiMu.newTiMu
//     ul.Zy_ulTop
//       li[onclick="addChoice(this)"][qid][qtype][role]
//         label.fl.before > span.num_option.choice<qid>[data=A]   ← 选中时加 check_answer
//         a.fl.after "选项文字"
//     input#answer<qid>[type=hidden]        ← 页面提交时读它
//     input#answertype<qid>[type=hidden]
//
// addChoice 的关键语义：**开关**。在已选中的选项上再点一次 = 取消选中。
// 这就是"选了以后又被清除"的直接机制。

function hasMark(el, m) {
  return String((el && el.className) || '')
    .split(/\s+/)
    .includes(m);
}
function addMark(el, m) {
  const set = new Set(String((el && el.className) || '').split(/\s+/).filter(Boolean));
  set.add(m);
  el.className = [...set].join(' ');
}
function delMark(el, m) {
  el.className = String((el && el.className) || '')
    .split(/\s+/)
    .filter((x) => x && x !== m)
    .join(' ');
}

/**
 * @param {object} cfg
 *   labels   选项字母，如 ['A','B','C','D']
 *   type     'single' | 'multiple' | 'judge'
 *   values   { A:'true', B:'false' }（判断题）
 *   selected 初始已选中的字母
 *   qid      题目 id（默认 1）
 *   index    题号
 *   stem     题干
 *   silent   页面既不给勾选标记、也不写隐藏域（用来验证"读不出状态时绝不重复点"）
 */
function makeQuestion(cfg) {
  const labels = cfg.labels;
  const values = cfg.values || {};
  const type = cfg.type || 'single';
  const multi = type === 'multiple';
  const qid = String(cfg.qid || '1');
  const silent = !!cfg.silent;
  const clicks = [];

  const hidden = {
    tagName: 'INPUT',
    type: 'hidden',
    id: 'answer' + qid,
    name: 'answer' + qid,
    value: '',
  };
  const answerType = {
    tagName: 'INPUT',
    type: 'hidden',
    id: 'answertype' + qid,
    name: 'answertype' + qid,
    value: String(cfg.answerType || 0),
  };

  const options = labels.map((L) => {
    const span = {
      tagName: 'SPAN',
      className: 'num_option choice' + qid,
      attrs: { data: values[L] != null ? String(values[L]) : L },
      getAttribute(n) {
        return this.attrs[n] != null ? this.attrs[n] : null;
      },
      setAttribute(n, v) {
        this.attrs[n] = String(v);
      },
    };
    const li = {
      tagName: 'LI',
      className: 'font-cxsecret before-after',
      attrs: {
        qid,
        qtype: multi ? '1' : type === 'judge' ? '3' : '0',
        role: multi ? 'checkbox' : 'radio',
      },
      getAttribute(n) {
        return this.attrs[n] != null ? this.attrs[n] : null;
      },
      setAttribute(n, v) {
        this.attrs[n] = String(v);
      },
      removeAttribute(n) {
        delete this.attrs[n];
      },
      scrollIntoView() {},
      querySelectorAll(sel) {
        const s = String(sel || '*');
        if (s === '*' || s.includes('num_option') || s.includes('span')) return [span];
        return [];
      },
      querySelector(sel) {
        return String(sel || '').includes('num_option') ? span : null;
      },
    };
    // addChoice(this) 的等价实现
    li.click = function () {
      clicks.push(L);
      if (silent) return; // 模拟"点了但读不出状态"的页面
      if (hasMark(span, 'check_answer')) {
        delMark(span, 'check_answer');
      } else {
        if (!multi) options.forEach((o) => delMark(o.span, 'check_answer'));
        addMark(span, 'check_answer');
      }
      const picked = options
        .filter((o) => hasMark(o.span, 'check_answer'))
        .map((o) => String(o.span.attrs.data));
      hidden.value = picked.join('');
    };
    return { label: L, node: li, span, value: String(values[L] != null ? values[L] : L) };
  });

  const node = {
    tagName: 'DIV',
    className: 'TiMu newTiMu',
    attrs: { data: multi ? '1' : type === 'judge' ? '3' : '0' },
    getAttribute(n) {
      return this.attrs[n] != null ? this.attrs[n] : null;
    },
    querySelectorAll(sel) {
      const s = String(sel || '');
      if (s.includes('li')) return options.map((o) => o.node);
      if (s.includes('input')) return [hidden, answerType];
      return [];
    },
    querySelector(sel) {
      const s = String(sel || '');
      if (silent) return null; // 没有隐藏域
      if (s.includes('input')) return hidden;
      if (s.includes('name^="answer"')) return hidden;
      return null;
    },
    scrollIntoView() {},
  };

  for (const L of cfg.selected || []) {
    const o = options.find((x) => x.label === L);
    if (o) addMark(o.span, 'check_answer');
  }
  hidden.value = options
    .filter((o) => hasMark(o.span, 'check_answer'))
    .map((o) => String(o.span.attrs.data))
    .join('');

  const q = {
    seq: cfg.seq != null ? cfg.seq : 0,
    index: cfg.index != null ? cfg.index : 1,
    qid,
    type,
    stem: { text: cfg.stem || '题干', images: [] },
    options: options.map((o) => ({
      label: o.label,
      text: '选项' + o.label,
      node: o.node,
      value: o.value,
    })),
    answers: { mine: hidden.value, right: '', score: '', judge: '' },
    node,
    hidden,
    editors: [],
    _legacy: true,
  };

  return { q, options, clicks, hidden, answerType, node };
}

module.exports = { makeQuestion, hasMark, addMark, delMark };
