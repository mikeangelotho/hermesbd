import {test,expect} from '@playwright/test';

test('all swarms inhabit one campus and focusing a room never removes other agents',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/?source=demo');
  await expect(page.getByTestId('scene-status')).toHaveText('ready',{timeout:30000});
  const canvas=page.getByTestId('scene-canvas');
  await expect(canvas).toHaveAttribute('data-agents','33');
  await expect(canvas).toHaveAttribute('data-rooms','5');
  await expect(canvas).toHaveAttribute('data-focus','all');
  await expect.poll(async()=>Number(await canvas.getAttribute('data-draw-calls'))).toBeGreaterThan(0);
  expect(Number(await canvas.getAttribute('data-draw-calls'))).toBeLessThan(500);
  expect(Number(await canvas.getAttribute('data-triangles'))).toBeLessThan(18000);
  expect(Number(await canvas.getAttribute('data-total-triangles'))).toBeLessThan(34000);
  await page.getByRole('button',{name:'Open team',exact:true}).click();
  await expect(page.getByTestId('agent-row')).toHaveCount(33);
  await page.getByRole('button',{name:/^Development, 10 agents/}).click();
  await expect(page.getByTestId('agent-row')).toHaveCount(10);
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-agents','33');
  await expect(canvas).toHaveAttribute('data-focus','development');
  await page.reload();
  await expect(page.getByTestId('scene-status')).toHaveText('ready',{timeout:30000});
  await expect(canvas).toHaveAttribute('data-focus','development');
  await page.getByRole('button',{name:'Show all rooms',exact:true}).click();
  await expect(canvas).toHaveAttribute('data-focus','all');
  await expect(canvas).toHaveAttribute('data-agents','33');
  expect(errors).toEqual([]);
});

test('continuous hall keeps 5 fixed zones across roster growth and live refresh updates active and resting stations',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  let phase:'idle'|'active'|'surge'='idle';
  await page.route('**/api/office',async route=>{
    const observedAt=new Date().toISOString();
    const base=['studio','development','game','science','general'].map(team=>({
      id:`${team}-fixture`,
      name:`${team} fixture`,
      role:'Test fixture',
      team,
      state:team==='development'&&phase==='active'?'working':'idle',
      observedAt,
      activity:'Controlled test observation',
    }));
    const extra=phase==='surge'
      ? Array.from({length:10},(_,i)=>({id:`studio-surge-${i}`,name:`Studio surge ${i}`,role:'Test fixture',team:'studio',state:'working',observedAt,activity:'Controlled test observation'}))
      : [];
    await route.fulfill({json:{schemaVersion:1,mode:'live',source:'hermes-local',sourceHealth:'connected',observedAt,pollIntervalMs:30000,agents:[...base,...extra],warnings:[]}});
  });
  await page.goto('/?team=all');
  const canvas=page.getByTestId('scene-canvas');
  await expect(page.getByTestId('scene-status')).toHaveText('ready',{timeout:30000});
  await expect(canvas).toHaveAttribute('data-agents','5');
  await expect(canvas).toHaveAttribute('data-rooms','5');
  type Row={id:string;team:string;state:string;activity:string;seat:string;pose:string|null;x:number;z:number};
  const poses=async():Promise<Row[]>=>JSON.parse(await canvas.getAttribute('data-assignments')??'[]');
  await expect.poll(async()=>(await poses()).length).toBe(5);
  const initial=await poses();
  const expectedPose:Record<string,string>={studio:'lounge',development:'docked',game:'controller',science:'meditative',general:'resting'};
  expect(new Set(initial.map(r=>`${r.x},${r.z}`)).size,'each zone places its agent in world-space coordinates').toBe(5);
  for(const row of initial){
    expect(['couch','dock','lookout']).toContain(row.seat);
    expect(row.pose).toBe(expectedPose[row.team]);
  }
  const restDev=initial.find(r=>r.team==='development')!;
  await page.getByRole('button',{name:'Open status',exact:true}).click();
  phase='active';
  await page.getByRole('button',{name:'Refresh status',exact:true}).click();
  await expect.poll(async()=>{
    const dev=(await poses()).find(a=>a.team==='development');
    return dev?[dev.state,dev.seat,dev.pose,Math.hypot(dev.x-restDev.x,dev.z-restDev.z)>1]:null;
  }).toEqual(['working','desk',null,true]);
  await expect(canvas).toHaveAttribute('data-rooms','5');

  phase='idle';
  await page.getByRole('button',{name:'Refresh status',exact:true}).click();
  await expect.poll(async()=>{
    const dev=(await poses()).find(a=>a.team==='development');
    return dev?[dev.state,dev.seat,dev.pose,dev.x,dev.z]:null;
  }).toEqual(['idle',restDev.seat,restDev.pose,restDev.x,restDev.z]);

  phase='surge';
  await page.getByRole('button',{name:'Refresh status',exact:true}).click();
  await expect(canvas).toHaveAttribute('data-agents','15');
  await expect(canvas).toHaveAttribute('data-rooms','5');
  const surgedDev=(await poses()).find(a=>a.id==='development-fixture')!;
  expect([surgedDev.x,surgedDev.z]).toEqual([restDev.x,restDev.z]);
  await page.keyboard.press('Escape');
  await expect(page.getByTitle('Focus Development',{exact:true})).toContainText('0 working');
});
