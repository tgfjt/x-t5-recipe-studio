import rawpy,numpy as np,tifffile,json,sys,os,cv2
os.chdir('/tmp/hdr/raw')
S2X=np.array([[.4124564,.3575761,.1804375],[.2126729,.7151522,.0721750],[.0193339,.1191920,.9503041]])
CM=np.array([11809,-5358,-1141,-4248,12164,2343,-514,1097,5848]).reshape(3,3)/1e4
A=CM@S2X; A=A/A.sum(1,keepdims=True)   # linear sRGB(D65) -> X-T5 white-balanced camera RGB
def load(i,half=False):
    r=rawpy.imread(f'{i}.dng')
    raw=r.raw_image_visible.astype(np.float32)
    bl=np.array(r.black_level_per_channel,dtype=np.float32);wl=float(r.white_level)
    cols=r.raw_colors_visible
    lin=(raw-bl[cols])/(wl-bl.mean())
    lsm=tifffile.imread(f'{i}.lsm.tiff').astype(np.float32)
    if lsm.shape[0] in(3,4) and lsm.ndim==3 and lsm.shape[-1] not in(3,4):lsm=lsm.transpose(1,2,0)
    H,W=raw.shape
    # channel map: raw_colors 0 R,1 G,2 B,3 G2 ; lsm R,Gr,Gb,B
    m={0:0,1:1,3:min(2,lsm.shape[2]-1),2:lsm.shape[2]-1}
    for c,l in m.items():
        g=cv2.resize(lsm[...,l],(W,H),interpolation=cv2.INTER_LINEAR)
        lin=np.where(cols==c,lin*g,lin)
    wb=np.array(r.camera_whitebalance[:3],dtype=np.float32);wb/=wb[1]
    for c,g in((0,wb[0]),(2,wb[2])):lin=np.where(cols==c,lin*g,lin)
    pat=r.raw_pattern;desc=r.color_desc.decode()
    p=''.join(desc[pat[y,x]] for y in(0,1) for x in(0,1))
    code={'RGGB':cv2.COLOR_BayerRGGB2RGB_EA,'BGGR':cv2.COLOR_BayerBGGR2RGB_EA,'GRBG':cv2.COLOR_BayerGRBG2RGB_EA,'GBRG':cv2.COLOR_BayerGBRG2RGB_EA}[p]
    mx=8.0
    u=np.clip(lin/mx*65000+256,0,65535).astype(np.uint16)
    rgb=(cv2.cvtColor(u,code).astype(np.float32)-256)/65000*mx
    clip=max(1.0,1.0)
    flip=r.sizes.flip
    return rgb,wb,flip
if __name__=='__main__':
    for i in map(int,sys.argv[1:]):
        rgb,wb,flip=load(i)
        k={3:2,5:1,6:3}.get(flip,0)
        rgb=np.rot90(rgb,k)
        # desaturate clipped highlights: channels saturate at min(wb)=1 after WB
        sat=1.0
        M=np.array([float(x) for x in open(f'{i}.ccm').read().split()]).reshape(3,3)
        h,w=rgb.shape[:2];s=2560/max(h,w)
        # highlight reconstruction (blend to neutral above sensor clip)
        mn=rgb.min(2);t=np.clip((rgb.max(2)-0.9)/0.35,0,1)*np.clip((mn-.55)/.4,0,1)
        lum=np.maximum(rgb.max(2),0)
        rgb=rgb*(1-t[...,None])+lum[...,None]*t[...,None]
        sm=cv2.resize(rgb,(round(w*s),round(h*s)),interpolation=cv2.INTER_AREA)
        srgb=sm@M.T
        cam=srgb@A.T
        np.save(f'{i}.npy',cam.astype(np.float16))
        l=cam@[.25,.6,.15]
        print(i,cam.shape,'wb',wb.round(2),'flip',flip,'pct',np.percentile(l,[1,25,50,75,95,99,99.9]).round(4))
