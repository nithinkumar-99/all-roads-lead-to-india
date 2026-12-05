"""Check the built network with an independent router.

Routes with SciPy instead of the app's own Dijkstra and prints the figures the
Delhi poster shows, plus a table of city-to-city drives to compare against
known journeys. Run after build_network.py.
"""
import gzip
import json
import math
import struct
from pathlib import Path

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra

raw = gzip.open(Path(__file__).parent.parent / "data" / "india-roads.bin").read()
n=struct.unpack('<I',raw[:4])[0]; H=json.loads(raw[4:4+n]); base=4+n
while base%8: base+=1
A={k:np.frombuffer(raw,dtype=dt,count=size,offset=base+off) for k,dt,off,size in H['arrays']}
nj=H['nj']; Q=H['Q']; jx=H['x0']+A['jx']*Q; jy=H['y0']+A['jy']*Q
P=H['proj']; d=math.pi/180
def albers(lon,lat):
    p1,p2,p0,l0=P['p1']*d,P['p2']*d,P['p0']*d,P['l0']*d; R=P['R']
    nn=(math.sin(p1)+math.sin(p2))/2; C=math.cos(p1)**2+2*nn*math.sin(p1)
    rho0=R*math.sqrt(C-2*nn*math.sin(p0))/nn; th=nn*(lon*d-l0); rho=R*math.sqrt(C-2*nn*math.sin(lat*d))/nn
    return rho*math.sin(th), rho0-rho*math.cos(th)
C={(c[0],H['states'][c[1]][0]):c for c in H['cities']}
def junc(name,st):
    c=C[(name,st)]; x,y=albers(c[3],c[4]); return int(np.argmin((jx-x)**2+(jy-y)**2))
def graph(w):
    # parallel links: keep the cheaper one, as Dijkstra would
    u=np.minimum(A['lu'],A['lv']).astype(np.int64); v=np.maximum(A['lu'],A['lv']).astype(np.int64)
    order=np.lexsort((w,v,u)); u,v,w2=u[order],v[order],w[order]
    first=np.ones(len(u),bool); first[1:]=(u[1:]!=u[:-1])|(v[1:]!=v[:-1])
    return coo_matrix((w2[first],(u[first],v[first])),shape=(nj,nj)).tocsr()
Gt=graph(A['lt'].astype(np.float64)); Gk=graph(A['lk'].astype(np.float64)); Gs=graph(A['lslow'].astype(np.float64))
def fmt(m): m=round(m); return f"{m//60} h {m%60:02d} m"
delhi=junc('Delhi','DL')
dt=dijkstra(Gt,directed=False,indices=delhi)
pop=A['jpop'].astype(np.float64)
o=np.argsort(dt,kind='stable'); cum=np.cumsum(pop[o]); half=dt[o][np.searchsorted(cum,cum[-1]/2)]
far=o[np.flatnonzero(pop[o]>1e-5)[-1]]
print('Delhi: reachable',np.isfinite(dt).sum(),'of',nj,'| half of people within',fmt(half),'| farthest',fmt(dt[far]))
ds=dijkstra(Gs,directed=False,indices=delhi)
w=pop; print('four-lane effect: avg saved',fmt(((ds-dt)*w).sum()/w.sum()),'pct',round(100*((ds-dt)*w).sum()/(ds*w).sum()))
pairs=[('Delhi','DL','Mumbai','MH'),('Delhi','DL','Kolkata','WB'),('Delhi','DL','Chennai','TN'),('Delhi','DL','Bengaluru','KA'),('Chennai','TN','Bengaluru','KA'),('Mumbai','MH','Pune','MH'),('Mumbai','MH','Kolkata','WB'),('Mumbai','MH','Nagpur','MH'),('Delhi','DL','Jaipur','RJ'),('Delhi','DL','Agra','UP'),('Srinagar','JK','Kanyakumari','TN'),('Hyderabad','TS','Bengaluru','KA'),('Kolkata','WB','Guwahati','AS'),('Delhi','DL','Chandigarh','CH'),('Ahmedabad','GJ','Mumbai','MH'),('Delhi','DL','Leh','LA')]
for a,sa,b,sb in pairs:
    ja,jb=junc(a,sa),junc(b,sb)
    t=dijkstra(Gt,directed=False,indices=ja)[jb]; k=dijkstra(Gk,directed=False,indices=ja)[jb]
    print(f"{a:10s} -> {b:12s} fastest {fmt(t):>10s}   shortest {k:7.0f} km")
