import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
const openMachineAction = async (page, name, label) => {
  await page.getByRole('button', { name: 'View details for ' + name, exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
};

export async function checkTerminalConnections(browser, root, output) {
  const base='http://127.0.0.1:4178';
  const child=spawn(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'--mode','test','--host','127.0.0.1','--port','4178'],{cwd:root,env:{...process.env,VITE_DEMO:'false'},windowsHide:true,stdio:'ignore'});
  const context=await browser.newContext({viewport:{width:1280,height:900}});
  try {
    let ready=false;for(let i=0;i<100;i++){try{ready=(await fetch(base)).ok;}catch{}if(ready)break;await new Promise(resolve=>setTimeout(resolve,150));}assert.ok(ready,'Terminal check server did not start');
    const page=await context.newPage(),errors=[],sockets=[];let closed=0;
    page.on('pageerror',error=>errors.push(error.message));
    await page.clock.install();
    const account={id:'test-account',label:'Test account',enabled:true};
    const machine={id:'test-machine',name:'connection-check',state:'running',operationId:null,spec:{vcpus:2,memMiB:1024},runtime:{ready:true}};
    await page.route('**/api/**',async route=>{
      const url=new URL(route.request().url());
      const body=url.pathname==='/api/session'?{authenticated:true,username:'test-admin'}
        :url.pathname==='/api/accounts'?{accounts:[account]}
        :url.pathname==='/api/actions'?{actions:[]}
        :url.pathname==='/api/keepalive'?{intervalMinutes:1,maxMachines:20,settings:{leaseTtlSeconds:300,leaseName:'keepalive',rotate:true,rotateMarginMinutes:10,autoResume:true},policies:[],lastRunAt:null}
        :url.pathname.endsWith('/machines')?{machines:[machine],checkedAt:new Date(Date.now()+600000).toISOString()}:{};
      await route.fulfill({json:body});
    });
    await page.routeWebSocket('**/terminal?*',socket=>{
      sockets.push(socket);socket.onClose(()=>closed++);
      socket.send(JSON.stringify({type:'session',persistent:true}));
      socket.send(Buffer.from('connected session '+sockets.length+'\r\n'));
    });
    await page.goto(base+'/machines');
    const open=()=>openMachineAction(page,'connection-check','Terminal');
    const terminal=page.getByRole('dialog',{name:'connection-check',exact:true});
    const restore=()=>page.getByRole('button',{name:'Restore terminal for connection-check',exact:true}).click();
    const minimize=()=>terminal.getByRole('button',{name:'Minimize terminal window',exact:true}).click();
    const close=()=>terminal.getByRole('button',{name:'Close terminal',exact:true}).click();
    // Development StrictMode probes every new terminal with a mount/unmount cycle.
    // Measure connection changes after that cycle has settled.
    const readyTerminal=()=>terminal.getByText(/connected session \d+/).first().waitFor();
    await open();await readyTerminal();
    const initialConnections=sockets.length,initialClosed=closed;
    const original=await terminal.boundingBox();
    await minimize();await terminal.waitFor({state:'hidden'});
    sockets.at(-1).send(Buffer.from('output while minimized\r\n'));
    await page.clock.fastForward(61000);assert.equal(closed,initialClosed);assert.equal(sockets.length,initialConnections);
    await restore();await terminal.getByText('output while minimized',{exact:false}).first().waitFor();assert.deepEqual(await terminal.boundingBox(),original);
    await close();await page.clock.fastForward(59000);assert.equal(closed,initialClosed);
    await open();await terminal.waitFor();assert.equal(sockets.length,initialConnections);
    await page.clock.fastForward(61000);assert.equal(closed,initialClosed);
    await close();await page.screenshot({path:path.join(output,'terminal-dock-countdown.png')});
    await page.clock.fastForward(61000);await page.waitForFunction(()=>!document.querySelector('.floating-terminal'));assert.equal(closed,initialClosed+1);
    await open();await readyTerminal();const beforeImmediate=closed;
    await minimize();await page.getByRole('button',{name:'Disconnect terminal for connection-check now',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.floating-terminal'));assert.equal(closed,beforeImmediate+1);
    await open();await readyTerminal();const beforeLogout=closed;await minimize();
    await page.getByRole('link',{name:/Activity log/}).filter({visible:true}).click();assert.equal(closed,beforeLogout);
    await page.goBack();await page.getByRole('button',{name:'Sign out',exact:true}).filter({visible:true}).click();
    await page.getByRole('heading',{name:'Sign in to your console',exact:true}).waitFor();assert.equal(closed,beforeLogout+1);assert.deepEqual(errors,[]);
  } finally { await context.close();child.kill(); }
}
