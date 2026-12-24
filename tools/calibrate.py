"""Measure the passthrough camera from a take: focal length, image centre, and its position and direction on the head.

  python calibrate.py take_cam.mp4 take_pose.json

Matches still features between frames and adjusts camera and points together; the head poses are taken as true.
Needs a take with a still scene in which the head turns and moves. Needs numpy, scipy, opencv, ffprobe.
"""
import sys
import numpy as np,json,cv2,subprocess,itertools
from scipy.optimize import least_squares
from scipy.sparse import lil_matrix
from scipy.spatial.transform import Rotation as R,Slerp
j=json.load(open(sys.argv[2]));rs=j['recorder_start_ms'];P=np.array(j['poses'],float).reshape(-1,8);tp=(P[:,0]-rs)/1000;SL=Slerp(tp,R.from_quat(P[:,4:]))
pts=sorted(float(x.strip(',')) for x in subprocess.run(["ffprobe","-v","error","-select_streams","v","-show_entries","packet=pts_time","-of","csv=p=0",sys.argv[1]],capture_output=True,text=True).stdout.split())
pts=np.array(pts);rv=SL(np.clip(pts-.11,tp[0],tp[-1]));sp=np.r_[9,np.degrees((rv[:-1].inv()*rv[1:]).magnitude())*30]
# the stillest frame in each window
pick=[];
for a in np.arange(.7,pts[-1]-1,max(1.15,pts[-1]/32)):
    i=np.where((pts>=a)&(pts<a+1.15))[0];pick.append(i[sp[i].argmin()])
pick=set(int(x) for x in pick);c=cv2.VideoCapture(sys.argv[1]);F=[];i=0
sf=cv2.SIFT_create(2500,contrastThreshold=.02)
while c.grab():
    if i in pick:
        g=cv2.cvtColor(c.retrieve()[1],cv2.COLOR_BGR2GRAY);k,d=sf.detectAndCompute(g,None);F.append((pts[i],np.array([x.pt for x in k]),d))
    i+=1
T=np.array([f[0] for f in F]);n=len(F);par={}
def find(x):
    while par.setdefault(x,x)!=x: x=par[x]
    return x
m=cv2.FlannBasedMatcher(dict(algorithm=1,trees=4),dict(checks=48))
for a,b in itertools.combinations(range(n),2):
    if b-a>6 and (b-a)%5: continue
    q=[x for x,y in m.knnMatch(F[a][2],F[b][2],k=2) if x.distance<.7*y.distance]
    if len(q)<20: continue
    A=F[a][1][[x.queryIdx for x in q]];B=F[b][1][[x.trainIdx for x in q]];_,mk=cv2.findFundamentalMat(A,B,cv2.FM_RANSAC,2.5,.999)
    if mk is None: continue
    for x,o in zip(q,mk[:,0]):
        if o: par[find((a,x.queryIdx))]=find((b,x.trainIdx))
G={}
for k in list(par): G.setdefault(find(k),[]).append(k)
tr=[v for v in G.values() if len({a for a,_ in v})==len(v)>=4]
tr.sort(key=len,reverse=True);tr=tr[:700]
fi=np.array([a for v in tr for a,_ in v]);ti=np.array([i for i,v in enumerate(tr) for _ in v]);uv=np.array([F[a][1][b] for v in tr for a,b in v])
print('frames',n,'tracks',len(tr),'obs',len(fi))
hp=lambda l:np.stack([np.interp(T-l,tp,P[:,1+k]) for k in range(3)],1)
N=12
def pose(q):
    l=q[11];Rc=SL(T-l)*R.from_euler('xyz',q[5:8],degrees=True);return Rc,hp(l)+SL(T-l).apply(q[8:11])
def proj(q,X):
    Rc,C=pose(q);v=Rc[fi].inv().apply(X[ti]-C[fi]);x=v[:,0]/-v[:,2];y=v[:,1]/v[:,2];r=x*x+y*y;d=1+q[3]*r+q[4]*r*r
    return np.c_[q[1]+q[0]*x*d,q[2]+q[0]*y*d],-v[:,2]
def tri(q):
    Rc,C=pose(q);x=(uv[:,0]-q[1])/q[0];y=(uv[:,1]-q[2])/q[0]
    u=x.copy();w=y.copy()
    for _ in range(5): r=u*u+w*w;d=1+q[3]*r+q[4]*r*r;u=x/d;w=y/d
    D=Rc[fi].apply(np.c_[u,-w,-np.ones(len(u))]);D/=np.linalg.norm(D,axis=1)[:,None];X=np.zeros((len(tr),3))
    for k in range(len(tr)):
        s=ti==k;M=np.eye(3)[None]-D[s][:,:,None]*D[s][:,None];X[k]=np.linalg.lstsq(M.sum(0)+1e-6*np.eye(3),(M@C[fi[s]][:,:,None]).sum(0)[:,0],rcond=None)[0]
    return X
q=np.array([1168,864,864,0,0,-10.5,0,0,0,-.02,-.06,.11]);X=tri(q)
S=lil_matrix((2*len(fi)+N,N+3*len(tr)),dtype=int);S[:2*len(fi),:N]=1
for c_ in range(3):
    for e in (0,1): S[2*np.arange(len(fi))+e,N+3*ti+c_]=1
S[2*len(fi)+np.arange(N),np.arange(N)]=1
p0=q.copy();sig=np.array([200,200,200,.3,.3,10,10,10,.06,.06,.06,.2])
fun=lambda z:np.r_[((proj(z[:N],z[N:].reshape(-1,3))[0]-uv)/2).ravel(),(z[:N]-p0)/sig]
z=np.r_[q,X.ravel()]
for ls in(20,3,1): z=least_squares(fun,z,jac_sparsity=S,loss='soft_l1',f_scale=ls,x_scale='jac',max_nfev=25).x
q=z[:N];u,dep=proj(q,z[N:].reshape(-1,3));e=np.linalg.norm(u-uv,axis=1);print('reproj px median/p90',np.median(e),np.percentile(e,90),'depth',np.percentile(dep,[5,50,95]).round(2))
for a,b in zip('f cx cy k1 k2 pitch yaw roll ox oy oz lag'.split(),q):print(a,round(float(b),4))
