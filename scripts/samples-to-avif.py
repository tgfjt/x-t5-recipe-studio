import numpy as np,json,os,cv2,imagecodecs,sys
from concurrent.futures import ProcessPoolExecutor
os.chdir('/tmp/hdr/raw')
ev={1294:1.6,1307:1.6,2074:1.0,2286:1.5,1055:1.0,2633:.6,2675:.2,2629:.5,59:.3,1414:1.2,86:.8,791:.8,1417:-.5,1431:-.9,1088:1.5,730:-.3,967:.4,2592:1.2,1839:1.0,1439:.8}
name={1294:'peak',1307:'forest',2074:'oak',2286:'backlit',1055:'face',2633:'goose',2675:'dog',2629:'blossom',59:'coneflower',1414:'houses',86:'square',791:'pizza',1417:'snow',1431:'snowfall',1088:'dusk',730:'shore',967:'bluehour',2592:'neon',1839:'study',1439:'gallery'}
crop={1294:(.25,.25,.75,.75),1088:(.17,.17,.83,.83)}
OUT='/tmp/samples';os.makedirs(OUT,exist_ok=True)
def one(i):
    x=np.load(f'{i}.npy').astype(np.float32)*2**ev[i]
    if i in crop:
        h,w=x.shape[:2];a,b,c,d=crop[i];x=x[int(b*h):int(d*h),int(a*w):int(c*w)]
    if i in(967,2592,1839,791,2675):
        y=(x@np.array([.25,.6,.15],np.float32))[...,None]
        g=np.sign(x)*np.abs(x)**(1/2.2);yg=np.maximum(y,0)**(1/2.2)
        ch=g-yg
        s=1.0 if i in(791,2675) else 1.0
        ch=np.stack([cv2.bilateralFilter(cv2.GaussianBlur(ch[...,k],(0,0),1.6),9,.09,5) for k in range(3)],-1)
        x=np.maximum(yg+ch,0)**2.2
    v=np.clip(x/4,0,1)**(1/2.4)
    full=np.round(v*1023).astype(np.uint16)
    b=imagecodecs.avif_encode(full,level=int(os.environ.get('Q','82')),speed=6,bitspersample=10,pixelformat=imagecodecs.AVIF.PIXEL_FORMAT.YUV444,numthreads=2)
    open(f'{OUT}/{name[i]}.avif','wb').write(b)
    h,w=full.shape[:2];s=560/max(h,w)
    lin=cv2.resize(np.maximum(x,0),(round(w*s),round(h*s)),interpolation=cv2.INTER_AREA)
    t=np.round(np.clip(lin/4,0,1)**(1/2.4)*1023).astype(np.uint16)
    b2=imagecodecs.avif_encode(t,level=78,speed=4,bitspersample=10,pixelformat=imagecodecs.AVIF.PIXEL_FORMAT.YUV444,numthreads=2)
    open(f'{OUT}/{name[i]}-s.avif','wb').write(b2)
    return name[i],w,h,len(b),len(b2)
if __name__=='__main__':
    ids=[int(a) for a in sys.argv[1:]] or list(ev)
    with ProcessPoolExecutor(3) as p:
        for r in p.map(one,ids):print(*r,flush=True)
