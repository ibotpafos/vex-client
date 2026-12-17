const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const React = require('react');
const { AndroidConfig } = require('@expo/config-plugins');
const { DOMParser } = require('@xmldom/xmldom');
const root = path.resolve(__dirname, '..');

// Real project TSX + real installed Expo modifier transforms; platform/UI mounts are adapters.
function fixture({width=360,height=800,fontScale=1,platform='android',insets={top:24,bottom:24,left:0,right:0},session=null,isLoading=false}={}) {
  const cache = new Map();
  const flatten = style => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
  const react = {...React,useEffect:()=>{},useState:value=>[value,()=>{}],useRef:current=>({current}),useMemo:fn=>fn(),useCallback:fn=>fn};
  const Stack = Object.assign(({children,...props})=>React.createElement('Stack',props,children),{
    Screen:'Screen',Protected:({guard,children})=>guard?children:null,
  });
  const ui = Object.fromEntries(['Button','Column','Host','Spacer','Text','ScrollView'].map(name=>[name,`UI${name}`]));
  const native = {Platform:{OS:platform},StyleSheet:{create:value=>value,flatten,hairlineWidth:0.5},
    FlatList:'FlatList',TextInput:'TextInput',
    Animated:{View:'AnimatedView'},useAnimatedValue:value=>({value,interpolate:config=>config}),
    useWindowDimensions:()=>({width,height,fontScale,scale:1}),View:'View',Text:'Text',Pressable:'Pressable',Image:'Image',ImageBackground:'ImageBackground',ScrollView:'ScrollView',AppState:{}};
  const boundaries = {
    '@/native/secureStore':{getItemAsync:async()=>null,setItemAsync:async()=>{}},
    '@/api/vexApi':{hasPaidEntitlement:()=>false},
    react,'react/jsx-runtime':require('react/jsx-runtime'),'react-native':native,
    expo:{requireNativeModule:name=>{assert.notEqual(platform,'web','web has no native ExpoUI module');assert.equal(name,'ExpoUI');return {};}},
    '@expo/ui':ui,'react-native-safe-area-context':{SafeAreaView:'SafeAreaView',useSafeAreaInsets:()=>insets,SafeAreaProvider:'SafeAreaProvider'},
    'lucide-react-native':Object.fromEntries(['ChevronRight','MapPin','Power','Settings','Shield'].map(name=>[name,name])),
    '@/native/cryptoPolyfill':{},'@/observability/sentry':{initSentry:()=>{},captureError:()=>{}},
    '@tanstack/react-query':{QueryClient:class {},QueryClientProvider:'QueryClientProvider',focusManager:{}},
    'expo-notifications':{setNotificationHandler:()=>{}},'expo-router':{Stack},'expo-status-bar':{StatusBar:'StatusBar'},
    '@/auth/session-context':{SessionProvider:'SessionProvider',useSession:()=>({session,isLoading})},
    '@/auth/splash-screen-controller':{SplashScreenController:'SplashScreenController'},'@/auth/systemAuth':{},'@/navigation/website':{},
    '@/components/android-update-overlay':{AndroidUpdateOverlay:'AndroidUpdateOverlay'},'@/components/ios-update-overlay':{IOSUpdateOverlay:'IOSUpdateOverlay'},
    '@/components/ota-update-overlay':{OtaUpdateOverlay:'OtaUpdateOverlay',OtaUpdateProvider:'OtaUpdateProvider'},
    '@/debug/render-profiler':{RenderProfilerOverlay:'RenderProfilerOverlay'},'@/ui/toast':{ToastProvider:'ToastProvider'},
    '@/vpn/vpn-connection-context':{VpnConnectionProvider:'VpnConnectionProvider'},'@/realtime/customer-realtime-context':{CustomerRealtimeProvider:'CustomerRealtimeProvider'},
  };
  function load(file) {
    const absolute=path.isAbsolute(file)?file:path.join(root,file);
    if(cache.has(absolute))return cache.get(absolute).exports;
    if(absolute.endsWith('.json'))return JSON.parse(fs.readFileSync(absolute,'utf8'));
    if(absolute.endsWith('.webp'))return 'fixture-photo';
    const module={exports:{}};cache.set(absolute,module);
    const code=ts.transpileModule(fs.readFileSync(absolute,'utf8'),{fileName:absolute,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
    new Function('require','module','exports','__DEV__',code)(id=>{
      if(Object.hasOwn(boundaries,id))return boundaries[id];
      let next;
      if(id.startsWith('@/'))next=path.join(root,'src',id.slice(2));
      else if(id==='@expo/ui/jetpack-compose/modifiers')next=path.join(root,'node_modules/@expo/ui/src/jetpack-compose/modifiers/index.ts');
      else if(id==='@expo/ui/swift-ui/modifiers')next=path.join(root,'node_modules/@expo/ui/src/swift-ui/modifiers/index.ts');
      else if(id.startsWith('.'))next=path.resolve(path.dirname(absolute),id);
      else throw Error(`Unadapted dependency ${id}`);
      const source=[next,next+'.'+platform+'.ts',next+'.ts',next+'.tsx',path.join(next,'index.ts')].find(p=>fs.existsSync(p)&&fs.statSync(p).isFile());assert.ok(source,`Missing ${id}`);return load(source);
    },module,module.exports,false);
    return module.exports;
  }
  return {load,flatten,native,react};
}
function expand(tree) {
  if(Array.isArray(tree))return tree.flatMap(expand);
  if(!tree||typeof tree!=='object')return tree;
  if(typeof tree.type==='function')return expand(tree.type(tree.props));
  if(typeof tree.type?.type==='function')return expand(tree.type.type(tree.props));
  return {...tree,props:{...tree.props,children:[tree.props?.children].flat(Infinity).map(expand)}};
}
function nodes(tree,ancestors=[]) {
  if(!tree||typeof tree!=='object')return [];
  return [{tree,ancestors},...[tree.props?.children].flat(Infinity).flatMap(child=>nodes(child,[...ancestors,tree]))];
}
const props = {connectionPhase:'idle',latencyText:'18 мс',selectionMode:'auto',protocolLabel:'AWG',location:{id:'de',countryCode:'DE',city:'Frankfurt'},
  onPowerPress:()=>{},onSettingsPress:()=>{},onLocationPress:()=>{},powerButtonDisabled:false};
const styleOf=(f,node)=>f.flatten(typeof node.props.style==='function'?node.props.style({pressed:false}):node.props.style);

test('hidden Android server panel cannot take touches or accessibility focus',()=>{
  const f=fixture();
  const {ServerPickerModal}=f.load('src/components/server-picker-panel.tsx');
  const rows=nodes(expand(React.createElement(ServerPickerModal,{visible:false,locations:[],selectionMode:'auto'})));
  const panel=rows.find(x=>x.tree.props.testID==='server-picker-layer').tree;
  assert.equal(panel.props.pointerEvents,'none');
  assert.equal(panel.props.importantForAccessibility,'no-hide-descendants');
});

test('location changes retain the last photo until the next image loads',()=>{
  const f=fixture();
  let photo='previous';
  f.react.useState=value=>value===true?[true,()=>{}]:[photo,next=>{photo=next;}];
  const hero=f.load('src/components/location-home-hero.tsx').LocationHomeHero;
  const images=()=>nodes(expand(hero(props))).filter(x=>x.tree.type==='Image').map(x=>x.tree.props);
  const pending=images();
  assert.deepEqual(pending.map(x=>x.source),['previous','fixture-photo']);
  for (const {style} of pending) {
    assert.equal(style?.width, '100%');
    assert.equal(style.height, '100%');
    assert.equal(style.position, 'absolute');
  }
  pending[1].onLoad();
  assert.deepEqual(images().map(x=>x.source),['fixture-photo']);
});

test('Android settings open directly without animating the full scroll view',()=>{
  const f=fixture();
  const routes=nodes(expand(f.load('app/(app)/_layout.tsx').default()));
  assert.equal(routes.find(x=>x.tree.props.name==='settings').tree.props.options.animation,'none');
});

test('Android app routing renders rows on demand and preserves selection and search',()=>{
  const f=fixture(),calls=[];
  const {UniversalVpnApplicationsContent}=f.load('src/components/universal-vpn-applications-content.android.tsx');
  const item={packageName:'app.fixture',label:'Fixture'};
  const rows=nodes(expand(UniversalVpnApplicationsContent({applications:[item],selectedPackages:new Set([item.packageName]),mode:'selected',
    onQueryChange:q=>calls.push(q),onModeChange:m=>calls.push(m),onToggleApplication:p=>calls.push(p)})));
  const list=rows.find(x=>x.tree.type==='FlatList').tree.props;
  assert.equal(list.keyExtractor(item),item.packageName);
  assert.ok(list.initialNumToRender<=10);
  assert.ok(list.maxToRenderPerBatch<=3);
  const row=expand(list.renderItem({item}));
  assert.equal(row.props.accessibilityState.checked,true);
  row.props.onPress();
  rows.find(x=>x.tree.type==='TextInput').tree.props.onChangeText('query');
  rows.find(x=>x.tree.props.testID==='vpn-mode-all').tree.props.onPress();
  assert.deepEqual(calls,['app.fixture','query','all']);
});

test('favorites only reorder visible countries, preserving auto selection and individual actions',()=>{
  const f=fixture(), calls=[];
  const {ServerPickerContent}=f.load('src/components/server-picker-panel.tsx');
  const locations=['DE','FI'].map((countryCode,i)=>({countryCode,id:countryCode,city:countryCode,
    healthyNodes:1,availability:'available',status:'active',latencyMs:i+1}));
  const render=()=>nodes(expand(React.createElement(ServerPickerContent,{locations,selectionMode:'auto',
    isVpnBusy:false,favorites:['FI','US'],onFavorite:code=>calls.push(code),onSelect:id=>calls.push('select-'+id)})));
  const rows=render().map(x=>x.tree.props);
  assert.deepEqual(rows.filter(p=>p.testID?.startsWith('server-picker-country-')).map(p=>p.testID),
    ['server-picker-country-fi','server-picker-country-de']);
  const pin=rows.find(p=>p.testID==='favorite-fi');
  assert.equal(pin.accessibilityState.checked,true);
  pin.onPress();
  assert.deepEqual(calls,['FI']);
  assert.equal(rows.find(p=>p.testID==='server-picker-auto').accessibilityState.selected,true);
});

test('only Android can bind the VPN tile, widget taps target a private activity',async()=>{
  const manifest=await AndroidConfig.Manifest.readAndroidManifestAsync(path.join(root,'android/app/src/main/AndroidManifest.xml'));
  const app=AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  const component=(kind,name)=>app[kind]?.find(item=>item.$['android:name']===name);
  const tile=component('service','.vpn.VexTileService');
  assert.equal(tile?.$['android:permission'],'android.permission.BIND_QUICK_SETTINGS_TILE');
  assert.equal(component('activity','.vpn.VexWidgetAction')?.$['android:exported'],'false');
  assert.equal(component('receiver','.vpn.VexWidget')?.$['android:exported'],'false');
});

test('quick controls only act on matching settled states and never release a leak block',()=>{
  const {canRunQuickAction}=fixture().load('src/vpn/quickAction.ts');
  const off={state:'disconnected'},on={state:'connected',verified:true};
  assert.ok(canRunQuickAction('connect','idle',off));
  assert.ok(canRunQuickAction('disconnect','connected',on));
  for(const [request,phase,status] of [['connect','idle',on],['disconnect','connected',off],
    ['disconnect','connected',{...on,verified:false}],['connect','idle',{...off,leakProtection:'blocking'}],
    ['disconnect','verifying',on],['connect','blocked',off],['other','idle',off]]) {
    assert.equal(canRunQuickAction(request,phase,status),false);
  }
});

test('Android sheet offers retry on error and highlights automatic selection',()=>{
  const f=fixture();let retries=0;
  const {ServerPickerContent}=f.load('src/components/server-picker-panel.tsx');
  const rows=nodes(expand(React.createElement(ServerPickerContent,{locations:[],selectionMode:'auto',refreshError:true,onRetry:()=>retries++})));
  const auto=rows.find(x=>x.tree.props.testID==='server-picker-auto').tree;
  assert.equal(auto.props.disabled,true);
  assert.equal(auto.props.accessibilityState.selected,true);
  rows.find(x=>x.tree.props.testID==='server-picker-retry').tree.props.onPress();
  assert.equal(retries,1);
});

test('the web navigator can load the welcome screen without native SwiftUI',()=>{
  const f=fixture({platform:'web'});
  const welcome=f.load('src/components/universal-sign-in-welcome.tsx');
  assert.ok(welcome.UniversalSignInWelcome({onContinue:()=>{}}));
});

test('iOS keeps the SwiftUI frame on the welcome screen',()=>{
  const f=fixture({platform:'ios'});
  const welcome=f.load('src/components/universal-sign-in-welcome.tsx');
  const entries=nodes(expand(welcome.UniversalSignInWelcome({onContinue:()=>{}})));
  const column=entries.find(x=>x.tree.type==='UIColumn').tree;
  assert.ok(column.props.modifiers[0].minHeight>0);
});

test('Android launch keeps the dark surface without mounting a temporary Compose host',()=>{
  const f=fixture({isLoading:true});
  const entries=nodes(expand(f.load('app/_layout.tsx').default()));
  assert.equal(entries.some(x=>x.tree.type==='UIHost'),false);
  assert.ok(entries.some(x=>styleOf(f,x.tree).backgroundColor==='#111416'));
  const theme=fs.readFileSync(path.join(root,'android/app/src/main/res/values/styles.xml'),'utf8');
  assert.match(theme,/android:windowBackground">#111416</);
  const ready=nodes(expand(fixture({isLoading:false,session:null}).load('app/_layout.tsx').default()));
  const stack=ready.find(x=>x.tree.type==='Stack').tree;
  assert.equal(stack.props.screenOptions?.contentStyle?.backgroundColor,'#111416');
});

test('power control identifies the action and colors only a connected tunnel green',()=>{
  const f=fixture();
  for(const [connectionPhase,label,color] of [['connected','Отключить VPN','#55D6A9'],['idle','Подключить','#43D9E7'],['blocked','Отключить','#F3C969']]){
    const entries=nodes(expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero({...props,connectionPhase})));
    assert.ok(entries.some(x=>x.tree.props.accessibilityLabel===label));
    assert.equal(entries.find(x=>x.tree.type==='Shield').tree.props.color,color);
    const location=entries.find(x=>x.tree.props.accessibilityLabel?.startsWith('Выбрать локацию')).tree;
    assert.notEqual(styleOf(f,location).backgroundColor,'transparent');
  }
});

test('power feedback stays inside the control and auto protocol belongs to the location',()=>{
  const f=fixture();
  const entries=nodes(expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero({...props,protocolLabel:'Авто'})));
  const button=entries.find(x=>x.tree.props.accessibilityLabel==='Подключить').tree;
  assert.equal(typeof button.props.onPressIn,'function');
  assert.equal(typeof button.props.onPressOut,'function');
  const badge=entries.find(x=>x.tree.props.testID==='home-saved-protocol');
  assert.ok(badge.ancestors.some(x=>x.props.title==='Выбрать локацию'||x.props.accessibilityLabel?.startsWith('Выбрать локацию')));
});

test('the active protocol replaces the preference on the location row',()=>{
  const f=fixture();
  const entries=nodes(expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero({...props,connectionPhase:'connected',protocolLabel:'Авто',activeProtocol:'AmneziaWG'})));
  assert.equal(entries.find(x=>x.tree.props.testID==='home-active-protocol')?.tree.props.children[0],'AmneziaWG');
  assert.ok(!entries.some(x=>x.tree.props.testID==='home-saved-protocol'));
});

test('motion respects reduced motion and never loops on idle',()=>{
  for (const [phase, reduced, loops] of [['idle',false,0],['connecting',true,0],['connecting',false,8],['connected',false,1]]) {
    const f=fixture(), timings=[], cleanups=[];
    let iterations=0,stopped=false;
    f.react.useState=()=>[reduced,()=>{}];
    f.react.useEffect=fn=>cleanups.push(fn());
    f.native.AccessibilityInfo={addEventListener:()=>({remove(){}}),isReduceMotionEnabled:async()=>reduced};
    f.native.useAnimatedValue=()=>({setValue(){},interpolate:config=>config});
    f.native.Animated.timing=(_,config)=>{timings.push(config);return {start(){}};};
    f.native.Animated.loop=(_,config)=>({start(){iterations=config.iterations;},stop(){stopped=true;}});
    const tree=expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero({...props,connectionPhase:phase}));
    const button=nodes(tree).find(x=>x.tree.props.onPressIn).tree;
    button.props.onPressIn();button.props.onPressOut();
    assert.equal(iterations,loops);
    assert.deepEqual(timings.slice(loops?1:0).map(t=>t.toValue),reduced?[]:[0.96,1]);
    assert.ok(timings.every(t=>t.useNativeDriver&&!t.isInteraction));
    cleanups.forEach(clean=>clean?.());
    assert.equal(stopped,loops>0);
  }
});

test('a narrow location row keeps room for the name and latency',()=>{
  const f=fixture({width:320,height:590,fontScale:1});
  const entries=nodes(expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero(props)));
  assert.equal(entries.some(x=>x.tree.type==='MapPin'),false);
  assert.ok(entries.some(x=>x.tree.type==='ChevronRight'));
});

test('power control reserves both status lines before the tunnel is connected',()=>{
  const f=fixture();
  for(const connectionPhase of ['idle','connecting','connected']){
    const tree=expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero({...props,connectionPhase}));
    const helper=nodes(tree).find(x=>['VPN выключен','Связь с сервером','Соединение защищено'].includes(x.tree.props.children?.[0]));
    const style=styleOf(f,helper.tree);
    assert.equal(style.minHeight,2*style.lineHeight);
  }
});

test('Android native orientation/back settings agree with real Expo config and retain service/auth boundaries',async()=>{
  const f=fixture();const config=f.load('app.config.ts').default({config:{}});
  const manifest=await AndroidConfig.Manifest.readAndroidManifestAsync(path.join(root,'android/app/src/main/AndroidManifest.xml'));
  const application=AndroidConfig.Manifest.getMainApplicationOrThrow(manifest),activity=AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  assert.equal(config.android.predictiveBackGestureEnabled,true);
  assert.equal(application.$['android:enableOnBackInvokedCallback'],'true');
  assert.equal(config.orientation,'default');assert.ok([undefined,'unspecified'].includes(activity.$['android:screenOrientation']));
  const generated=AndroidConfig.Orientation.setAndroidOrientation(config,structuredClone(manifest));
  assert.equal(AndroidConfig.Manifest.getMainActivityOrThrow(generated).$['android:screenOrientation'],'unspecified');
  assert.equal(activity.$['android:launchMode'],'singleTask');
  const auth=activity['intent-filter'].flatMap(x=>x.data??[]).find(x=>x.$['android:host']==='auth');
  assert.deepEqual(auth.$,{'android:scheme':'vexguard','android:host':'auth','android:pathPrefix':'/callback'});
  const open=activity['intent-filter'].find(x=>(x.data??[]).some(d=>d.$['android:host']==='open'));
  assert.deepEqual(open.data.map(d=>d.$),[{'android:scheme':'vexguard','android:host':'open'}]);
  assert.deepEqual(config.android.intentFilters.find(x=>x.data.some(d=>d.host==='open')).data,[{scheme:'vexguard',host:'open'}]);
  const systemVpn=(application.service??[]).filter(s=>(s['intent-filter']??[]).some(x=>(x.action??[]).some(a=>a.$['android:name']==='android.net.VpnService')));
  assert.deepEqual(systemVpn.map(x=>x.$['android:name']),['.vpn.VexBootProtectionService']);
});
test('Android adaptation does not widen the existing iPhone/iPad native orientation contract',()=>{
  const config=fixture().load('app.config.ts').default({config:{}});
  const native=new DOMParser().parseFromString(fs.readFileSync(path.join(root,'ios/VEX/Info.plist'),'utf8'),'application/xml');
  for(const key of ['UISupportedInterfaceOrientations','UISupportedInterfaceOrientations~ipad']){
    const node=Array.from(native.getElementsByTagName('key')).find(x=>x.textContent===key);
    let value=node.nextSibling;while(value&&value.nodeType!==1)value=value.nextSibling;
    assert.deepEqual(config.ios.infoPlist[key],Array.from(value.getElementsByTagName('string')).map(x=>x.textContent));
  }
});
for(const width of [280,320,800])test(`VexScreen respects horizontal safe bounds at ${width}dp`,()=>{
  const insets={left:44,right:28,top:24,bottom:24};const f=fixture({width,height:360,insets});
  const tree=expand(f.load('src/ui/vex-ui.tsx').VexScreen({children:'fixture'}));
  const safe=nodes(tree).find(x=>x.tree.type==='SafeAreaView').tree;
  assert.ok(safe.props.edges.includes('left')&&safe.props.edges.includes('right'));
  const shell=nodes(safe).find(x=>styleOf(f,x.tree).width!=null).tree;
  const style=styleOf(f,shell);assert.ok(style.width<=width-insets.left-insets.right);assert.ok(style.width>=0&&style.width<=430);
});
for(const dims of [{width:320,height:640,fontScale:2},{width:800,height:360,fontScale:2},{width:360,height:800,fontScale:1}]){
 test(`Android offers sign-in methods immediately at ${dims.width}dp`,()=>{
  const f=fixture(dims), calls=[];
  const tree=expand(f.load('src/components/universal-sign-in-welcome.tsx').AndroidSignInWelcome({
    onContinue:()=>calls.push('email'),onGoogle:()=>calls.push('google'),onWebsite:()=>calls.push('website'),
  }));
  for(const {tree:button} of nodes(tree))if(button.props.accessibilityRole==='button')button.props.onPress();
  assert.deepEqual(calls,['google','email','website']);
 });
 test(`Android welcome renders without Compose before Continue at ${dims.width}dp`,()=>{
  const f=fixture(dims);let continued=0;
  const tree=expand(f.load('src/components/universal-sign-in-welcome.tsx').AndroidSignInWelcome({onContinue:()=>continued++}));
  const entries=nodes(tree);
  assert.equal(entries.some(x=>x.tree.type==='UIHost'||x.tree.type==='UIButton'),false);
  const logo=entries.find(x=>x.tree.type==='Image').tree;
  assert.equal(logo.props.accessible,false);
  assert.ok(styleOf(f,logo).height <= (dims.height < 500 ? 64 : 112));
  assert.equal(entries.filter(x=>x.tree.props.accessibilityRole==='header').length,1);
  const entry=entries.find(x=>x.tree.props.accessibilityRole==='button');
  assert.ok(entry.ancestors.some(x=>x.type==='ScrollView'));
  const style=styleOf(f,entry.tree);
  assert.ok(style.minHeight>=48 && !style.height);
  assert.ok(style.maxWidth<=480);
  entry.tree.props.onPress();assert.equal(continued,1);
 });
 test(`welcome CTA grows and scrolls instead of fixing native text height (${dims.width}x${dims.height}, font${dims.fontScale})`,()=>{
  const f=fixture(dims);let continued=0;const tree=expand(f.load('src/components/universal-sign-in-welcome.tsx').UniversalSignInWelcome({onContinue:()=>continued++}));
  const entry=nodes(tree).find(x=>x.tree.type==='UIButton');assert.ok(entry.ancestors.some(x=>x.type==='UIScrollView'));
  const modifiers=f.load('node_modules/@expo/ui/src/universal/transformStyle.android.ts').transformToModifiers(entry.tree.props.style,{},entry.tree.props.modifiers);
  assert.equal(modifiers.some(x=>x.$type==='height'||x.$type==='size'),false);
  assert.ok(modifiers.some(x=>x.$type==='defaultMinSize'&&x.minHeight>=48));
  entry.tree.props.onPress();assert.equal(continued,1);
 });
}
for(const dims of [{width:320,height:480,fontScale:2},{width:800,height:360,fontScale:2}]){
 test(`real hero keeps full-size readable actions at ${dims.width}x${dims.height} font${dims.fontScale}`,()=>{
  const f=fixture(dims);const calls=[];
  const tree=expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero({...props,onPowerPress:()=>calls.push('power'),onSettingsPress:()=>calls.push('settings'),onLocationPress:()=>calls.push('location')}));
  const entries=nodes(tree);const buttons=entries.filter(x=>x.tree.props?.accessibilityRole==='button');assert.equal(buttons.length,3);
  const power=buttons.find(x=>x.tree.props.accessibilityLabel==='Подключить').tree;const powerStyle=styleOf(f,power);
  assert.notEqual(typeof powerStyle.height,'number');assert.ok(powerStyle.minHeight>=48);assert.ok(powerStyle.width==='100%'||powerStyle.width<=dims.width-48);
  for(const entry of entries.filter(x=>x.tree.type==='Text')){assert.notEqual(entry.tree.props.allowFontScaling,false);assert.notEqual(entry.tree.props.adjustsFontSizeToFit,true);assert.equal(entry.tree.props.numberOfLines,undefined);}
  const brand=entries.find(x=>x.tree.props.accessibilityLabel==='VEX VPN').tree;assert.notEqual(styleOf(f,brand).position,'absolute');
  buttons.forEach(x=>x.tree.props.onPress());assert.deepEqual(calls,['settings','power','location']);
  const location=buttons.find(x=>x.tree.props.accessibilityLabel?.startsWith('Выбрать локацию')).tree;assert.match(location.props.accessibilityLabel,/Выбранный протокол: AWG/);
  assert.equal(entries.find(x=>x.tree.props.testID==='home-selected-protocol').tree.props.children[0],'AWG');
 });
}
test('portrait appearance and existing disabled/busy semantics are preserved',()=>{
 const f=fixture();const normal=expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero(props));
 const power=nodes(normal).find(x=>x.tree.props.accessibilityLabel==='Подключить').tree;assert.equal(styleOf(f,power).height,184);
 const pending=expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero({...props,connectionPhase:'connecting',powerButtonDisabled:true}));
 const control=nodes(pending).find(x=>x.tree.props.accessibilityState?.busy).tree;assert.equal(control.props.disabled,true);assert.equal(control.props.accessibilityState.disabled,true);
});
for(const state of [{session:null,isLoading:false},{session:{user:{id:'fixture'}},isLoading:false},{session:null,isLoading:true}]){
 test(`actual root preserves auth/callback/protected routes (session=${!!state.session}, loading=${state.isLoading})`,()=>{
  const tree=expand(fixture(state).load('app/_layout.tsx').default());const names=nodes(tree).filter(x=>x.tree.type==='Screen').map(x=>x.tree.props.name);
  if(state.isLoading)assert.deepEqual(names,[]);else assert.deepEqual(names,['index','open','auth/callback',state.session?'(app)':'sign-in']);
 });
}
test('actual root recovery retry remains reachable through a scroll container',()=>{
 const f=fixture({width:640,height:320,fontScale:2});let retries=0;
 const tree=expand(f.load('app/_layout.tsx').ErrorBoundary({error:new Error('fixture'),retry:()=>retries++}));
 const entry=nodes(tree).find(x=>x.tree.type==='UIButton');assert.ok(entry.ancestors.some(x=>x.type==='UIScrollView'));
 entry.tree.props.onPress();assert.equal(retries,1);
});

test('short landscape reduces empty spacing without owning a nested scroll view',()=>{
 const f=fixture({width:800,height:360});const tree=expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero(props));const entries=nodes(tree);
 assert.equal(entries.some(x=>x.tree.type==='ScrollView'||x.tree.type==='UIScrollView'),false);
 assert.ok(entries.some(x=>styleOf(f,x.tree).minHeight===360));
 assert.ok(entries.some(x=>{const style=styleOf(f,x.tree);return style.minHeight===216&&style.paddingTop===0;}));
});
for (const {width,fontScale} of [
 {width:280,fontScale:1},{width:280,fontScale:1.3},{width:280,fontScale:2},
 {width:0,fontScale:1},{width:-10,fontScale:1},{width:96,fontScale:2},{width:312,fontScale:1.3},
]) test(`hero power frame respects remaining safe width at ${width}dp font${fontScale}`,()=>{
 const f=fixture({width,height:480,fontScale,insets:{left:44,right:28,top:24,bottom:24}});
 const entries=nodes(expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero(props)));
 const power=entries.find(x=>x.tree.props.accessibilityLabel==='Подключить');
 const frame=power.ancestors.find(x=>styleOf(f,x).borderWidth===1);assert.ok(frame);
 const frameStyle=styleOf(f,frame), availableWidth=Math.max(0,width-44-28-48);
 assert.ok(frameStyle.width>=0&&frameStyle.width<=availableWidth,`frame ${frameStyle.width} exceeds safe content ${availableWidth}`);
 const buttonStyle=styleOf(f,power.tree);
 if(availableWidth<192||fontScale>1.3){
  assert.equal(frameStyle.width,Math.min(320,availableWidth));assert.equal(buttonStyle.width,'100%');
  assert.equal(typeof buttonStyle.height,'string');assert.ok(buttonStyle.minHeight>=48);
 }else{assert.equal(frameStyle.width,192);assert.equal(buttonStyle.width,184);assert.equal(buttonStyle.height,184);}
 assert.equal(power.tree.props.disabled,false);assert.equal(power.tree.props.accessibilityRole,'button');
});

test('hero action stays inside asymmetric landscape cutouts',()=>{
 const f=fixture({width:320,height:480,fontScale:2,insets:{left:44,right:28,top:24,bottom:24}});
 const entries=nodes(expand(f.load('src/components/location-home-hero.tsx').LocationHomeHero(props)));
 assert.ok(entries.some(x=>{const style=styleOf(f,x.tree);return style.paddingLeft>=68&&style.paddingRight>=52;}));
 const power=entries.find(x=>x.tree.props.accessibilityLabel==='Подключить');
 const frame=power.ancestors.find(x=>styleOf(f,x).minHeight===192);assert.ok(frame);assert.ok(styleOf(f,frame).width<=200);
});


test('Android settings group rows without clipping each one to rounded corners',()=>{
  const f=fixture();
  const section=f.load('src/components/vex-settings-section.tsx').VexSection({title:'Настройки',children:'row'});
  assert.equal(section.props.collapsable,false);
  assert.notEqual(section.props.children[1].props.style.overflow,'hidden');
});

for (const platform of ['android','web','ios']) test(`actual HomeBody keeps short-screen content scrollable on ${platform}`, () => {
  const filename=path.join(root,'src/screens/home-screen.tsx');
  const tree=ts.createSourceFile(filename,fs.readFileSync(filename,'utf8'),ts.ScriptTarget.Latest,true);
  const declaration=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='HomeBody');
  assert.ok(declaration);
  const code=ts.transpileModule(declaration.getText(tree),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const load=id=>{assert.equal(id,'react/jsx-runtime');return require(id);};
  const body=new Function('require','exports','Platform','ScrollView',code+';return HomeBody;')(load,{}, {OS:platform},'ScrollView');
  const element=body({children:'fixture'});
  assert.equal(element.type,'ScrollView');assert.equal(element.props.contentContainerStyle.flexGrow,1);assert.equal(element.props.children,'fixture');
});


test('local VPN test receiver is restricted to privileged operators and absent from production manifest',async()=>{
  const local=await AndroidConfig.Manifest.readAndroidManifestAsync(path.join(root,'android/app/src/local/AndroidManifest.xml'));
  const receiver=local.manifest.application[0].receiver.find(v=>v.$['android:name']==='.vpn.VexVpnTestReceiver');
  assert.ok(receiver);assert.equal(receiver.$['android:exported'],'true');assert.equal(receiver.$['android:permission'],'android.permission.DUMP');
  const production=await AndroidConfig.Manifest.readAndroidManifestAsync(path.join(root,'android/app/src/main/AndroidManifest.xml'));
  assert.equal((AndroidConfig.Manifest.getMainApplicationOrThrow(production).receiver??[]).some(v=>v.$['android:name']==='.vpn.VexVpnTestReceiver'),false);
});
