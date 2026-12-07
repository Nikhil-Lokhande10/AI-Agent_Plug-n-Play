import json, matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch
plt.rcParams['font.family']='DejaVu Sans'
GREY='#ECECEA'; EDGE='#C9C9C2'; BLUE='#E4EEF9'; BLUEE='#2F6FD1'; TXT='#1B1B1B'; SUB='#555555'
def box(ax,x,y,w,h,title,sub='',fc='white',ec=EDGE,lw=1.2,ts=10.5,ss=8.6,dash=False):
    ax.add_patch(FancyBboxPatch((x,y),w,h,boxstyle='round,pad=0,rounding_size=0.12',fc=fc,ec=ec,lw=lw,ls='--' if dash else '-'))
    if title: ax.text(x+0.15,y+h-0.22,title,fontsize=ts,fontweight='bold',va='top',color=TXT)
    if sub: ax.text(x+0.15,y+h-0.55,sub,fontsize=ss,va='top',color=SUB,linespacing=1.35)
def arrow(ax,x1,y1,x2,y2,label=None,lx=None,ly=None,dash=False):
    ax.annotate('',xy=(x2,y2),xytext=(x1,y1),arrowprops=dict(arrowstyle='->',color='#8F8F88',lw=1.1,ls='--' if dash else '-'))
    if label: ax.text(lx if lx is not None else (x1+x2)/2+0.08, ly if ly is not None else (y1+y2)/2, label,fontsize=8,color=SUB,va='center')
# ── architecture v2 ──
fig,ax=plt.subplots(figsize=(13,9.6)); ax.set_xlim(0,13); ax.set_ylim(0,9.6); ax.axis('off')
ax.text(0.1,9.42,'v2.0: chat, connectors and computer use added; the core still holds every secret',fontsize=13,fontweight='bold',va='top')
box(ax,0.1,0.95,12.8,8.1,'Customer perimeter (on-premises or private cloud)',fc='none',ec='#BDBDB5',dash=True,ts=11)
box(ax,0.35,7.15,4.3,1.35,'User\'s browser','Chat web app + embedded widget\n(both served from the core origin)',fc=GREY)
box(ax,4.85,7.15,3.6,1.35,'Host backend','identity bridge: signs a short-lived\nuser assertion',fc=GREY)
box(ax,8.65,7.15,4.0,1.35,'User\'s Windows PC (v2.0)','Desktop agent: screenshots + input\nholds only its own device key',fc=GREY)
box(ax,0.35,2.6,8.1,4.0,'Wingman core (one container, holds all secrets)',fc=BLUE,ec=BLUEE,lw=1.8,ts=11)
mods=[('API, SSE, chat app','conversations, blocks'),('Identity and policy','sessions, default deny'),
      ('Agent loop v2','multi-step tools, limits'),('Confirmations + taint','arg-hash bound, untrusted input'),
      ('Packs','sql, calc, charts, visualize, m365, google, cu'),('LLM gateway','roles, budgets, local first'),
      ('Connection service (v2.0)','OAuth + PKCE, token vault'),('Device service (v2.0)','pairing, action channel')]
for i,(t,s_) in enumerate(mods):
    c=i%2; r=i//2
    box(ax,0.55+c*3.95,5.27-r*0.78,3.75,0.68,t,s_,ts=9.2,ss=7.4)
box(ax,8.75,4.7,3.9,1.6,'Executor','DuckDB, maths, chart export,\nembeddings; no network, no secrets')
box(ax,8.75,2.85,3.9,1.55,'Egress proxy (v2.0 explicit)','only route out; allowlist per pack;\nconnectors off in sovereign builds')
box(ax,0.35,1.15,3.9,1.15,'Core database','config, layers, plans, audit,\nencrypted tokens')
box(ax,4.45,1.15,3.9,1.15,'Customer databases','read-only role, tenant RLS')
box(ax,8.55,1.15,4.1,1.15,'Model server','local GPU (text + vision models)\nor an approved provider')
box(ax,1.0,0.0,6.2,0.72,'Microsoft Graph · Google APIs (outside, v2.0)','user\'s own delegated token; never in sovereign builds',fc='white',ts=9.5,ss=7.8)
box(ax,7.5,0.0,5.4,0.72,'PDRL release and licence service','signed software and licences only',fc='white',ts=9.5,ss=7.8)
arrow(ax,2.5,7.15,2.5,6.6,'chat, SSE',2.6,6.88)
arrow(ax,6.6,7.15,6.6,6.6,'assertion',6.7,6.88)
arrow(ax,10.6,7.15,7.9,6.15,'paired channel (TLS)',8.95,6.75)
arrow(ax,8.45,5.5,8.75,5.5)
arrow(ax,8.45,3.6,8.75,3.6)
arrow(ax,2.2,2.6,2.2,2.3); arrow(ax,6.4,2.6,6.4,2.3); arrow(ax,8.2,2.6,9.5,2.3)
arrow(ax,10.7,2.85,6.5,0.72,'connector calls',9.0,1.0) if False else None
ax.annotate('',xy=(5.6,0.72),xytext=(12.75,2.85),arrowprops=dict(arrowstyle='->',color='#8F8F88',lw=1.1,connectionstyle='angle,angleA=-90,angleB=0,rad=0'))
ax.text(12.0,0.85,'connector calls',fontsize=8,color=SUB,ha='right')
plt.savefig('arch-v2.png',dpi=150,bbox_inches='tight',facecolor='white'); plt.close()
# ── Gantt by phase and member ──
ph=json.load(open('phases.json'))
CAP=8
fig,ax=plt.subplots(figsize=(13,5.6))
cols={'A':'#2F6FD1','B':'#E07B39','C':'#3A9E6F'}
y=0; yt=[]; yl=[]
for p in ph:
    for o in p['byOwner']:
        ax.barh(y,(o['finish']-o['start'])/CAP,left=o['start']/CAP,color=cols[o['o']],height=0.7)
        y+=1
    yt.append(y-len(p['byOwner'])/2-0.5); yl.append(p['id']+' '+p['name'].replace(' (Claude-like experience)','').replace(', real data (Milestone 2)',' (M2)').replace(' (Milestone 1)',' (M1)'))
    ax.axhline(y-0.15,color='#DDDDDD',lw=0.6)
    y+=0.3
ax.set_yticks(yt); ax.set_yticklabels(yl,fontsize=9); ax.set_ylim(y,-0.6)
mx=max(p['finish'] for p in ph)/CAP
ax.set_xlim(0,int(mx)+1); ax.set_xticks(range(0,int(mx)+2,2)); ax.set_xticklabels([f"S{i+1}" for i in range(0,int(mx)+2,2)],fontsize=8)
ax.grid(axis='x',color='#EEEEEE'); ax.set_axisbelow(True)
from matplotlib.patches import Patch
ax.legend(handles=[Patch(color=cols[k],label=l) for k,l in [('A','Member A · Platform & Security'),('B','Member B · AI & Data'),('C','Member C · Experience & Integrations')]],loc='lower left',fontsize=8.5,frameon=False,ncol=3,bbox_to_anchor=(0,-0.2))
ax.set_title('Phases by member across sprints (computed schedule; each bar = first to last subtask of that member in the phase)',fontsize=10.5,loc='left')
for s in ['top','right']: ax.spines[s].set_visible(False)
plt.savefig('gantt.png',dpi=150,bbox_inches='tight',facecolor='white'); plt.close()
print('ok')
