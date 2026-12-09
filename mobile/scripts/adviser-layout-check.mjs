import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source = fs.readFileSync(new URL('../app/(tabs)/adviser.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const rules={};
const rulesCode=ts.transpileModule(fs.readFileSync(new URL('../../shared/conversational-split.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
vm.runInNewContext(rulesCode,{exports:rules,require:()=>({})});
function render(wide, keyboardOpen, embedded = false, empty = false, state = []) {
  let index=0;
  let arrayCount = 0;
  const exports = {};
  const dependencies = {
    "../../../shared/conversational-split":rules,
    react: { useEffect() {}, useRef: value => ({ current: value }), useState: value => {const i=index++;return [i in state?state[i]:Array.isArray(value) && arrayCount++ === 0 && !empty ? [{ role: 'user', content: 'How much did I spend?' }, { role: 'assistant', content: 'Here is your summary.' }] : value, next => {state[i]=next}] } },
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    'react-native': { View: 'View', KeyboardAvoidingView: 'KeyboardAvoidingView', Platform: { OS: 'ios' }, Pressable: 'Pressable' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 44, bottom: 34 }) },
    'expo-router': { useLocalSearchParams: () => ({}), router: {} },
    '../../src/adaptive-detail': { useDetailPane: () => wide },
    '../../src/adaptive': { useAdaptiveLayout: () => ({ dockHeight: 72 }) },
    '../../src/navigation-bar': { useKeyboardOpen: () => keyboardOpen },
    '../../src/session': { useSession: () => ({ offlineStatus: { online: true }, profileId: 'fixture', demo: false, data: {} }) },
    '../../src/ui': { useTheme: () => ({ colors: {} }), Body: 'Body', Card: 'Card', Icon: 'Icon', Notice: 'Notice', Screen: 'Screen' },
    '../../../shared/use-adviser-history': { createAdviserHistoryHook: () => () => ({ conversations: [], busy: false }) },
    '../../../shared/ask-clover-page': {askPagePrompts: () => ['How much did I spend?']},
    '../../src/adviser-input-tools': { AdviserInputTools: 'AdviserInputTools' },
  };
  vm.runInNewContext(code, { exports, require: name => dependencies[name] ?? new Proxy({}, { get: (_, key) => String(key) }) });
  return exports.AdviserConversation({embedded,pageContext:embedded ? {page:"transactions",title:"Transaction Details",transactionId:"tx-1"} : undefined});
}
function find(tree, predicate, parent) {
  if (Array.isArray(tree)) return tree.flatMap(child => find(child, predicate, parent));
  if (!tree || typeof tree !== 'object') return [];
  return [...(predicate(tree) ? [{ node: tree, parent }] : []), ...find(tree.props?.children, predicate, tree)];
}
for (const wide of [false, true]) for (const keyboard of [false, true]) {
  const tree = render(wide, keyboard);
  const composers = find(tree, node => node.type === 'AdviserInputTools');
  assert.equal(composers.length, 1, 'A reply must leave exactly one composer, even while resizing');
  assert.equal(composers[0].parent.props.style.paddingBottom, keyboard ? 16 : 122, 'After a reply, the composer must clear the visible navigation and safe area, without a duplicate gap above the keyboard');
  assert(find(tree, node => node.type === 'Screen').every(({ node }) => node.props.keyboardInsets === false), 'Chat uses its outer keyboard avoider, never a second inset');
}
console.log('PASS chat after-reply composer: phone/tablet, keyboard shown/hidden, dock clearance and one composer');

for (const keyboard of [false, true]) {
 const tree = render(false, keyboard, true);
 const composer = find(tree, node => node.type === 'AdviserInputTools');
 assert.equal(composer.length, 1);
 assert.equal(composer[0].parent.props.style.paddingBottom, keyboard ? 16 : 50, 'Sheet composer clears safe area without reserving the covered dock');
 assert(find(tree, node => node.type === 'Screen').every(({node}) => node.props.embedded === true && !node.props.sheet), 'Embedded chat never mounts another bottom navigation');
}
console.log('PASS contextual chat sheet: keyboard and safe-area padding, no nested navigation');

for (const keyboard of [false, true]) {
 const tree=render(false,keyboard,true,true);
 const composers=find(tree,n=>n.type==='AdviserInputTools');
 assert.equal(composers.length,1,'A new conversation has exactly one composer');
 assert.equal(composers[0].parent.props.style.paddingBottom, keyboard ? 16 : 50);
 assert.equal(composers[0].parent.props.children.at(-1).type,'AdviserInputTools','Suggestions precede the bottom composer');
}
console.log('PASS empty contextual chat keeps suggestions above the single bottom composer');

for(const action of ['onSend','onPhoto']){
  const state=[];
  const current=()=>render(false,false,false,true,state);
  const composer=()=>find(current(),node=>node.type==='AdviserInputTools')[0].node.props;
  const instructions='Split the bill between Alex and Bea\nTea for Alex\nEverything else equally';
  composer().onChangeText(instructions);
  composer()[action]();
  const editor=find(current(),node=>node.type==='BillEditor');
  assert.equal(editor.length,1);
  assert.equal(editor[0].node.props.initialMethod,'upload');
  assert.equal(editor[0].node.props.startSplit.instructions,instructions);
}
console.log('PASS native Ask text and photo handoff preserve instructions');
