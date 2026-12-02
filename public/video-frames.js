// Camera capture starts only after the user's explicit Start action.
window.createTomorrowFrameCapture = function({video,onStatus=function(){},upload,remove}){
  let media=null,timer=null,busy=false,generation=0,inFlight=null,clearing=false;
  const canvas=document.createElement('canvas');
  function stop(){generation++;clearTimeout(timer);timer=null;if(media)media.getTracks().forEach(track=>track.stop());media=null;video.srcObject=null;onStatus('已停止');}
  async function start(){
    if(clearing){onStatus('正在清理，请稍后开启');return;}
    stop();const current=generation;
    try{
      if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia)throw Error('摄像头需要HTTPS或本机安全环境');
      const granted=await navigator.mediaDevices.getUserMedia({video:{width:{ideal:640},height:{ideal:360}},audio:false});
      if(current!==generation){granted.getTracks().forEach(track=>track.stop());return;}
      media=granted;video.srcObject=media;video.muted=true;video.playsInline=true;await video.play();
      async function capture(){
        if(current!==generation||!media)return;
        if(!busy&&video.videoWidth){busy=true;try{
          canvas.width=Math.min(video.videoWidth,640);canvas.height=Math.round(canvas.width*video.videoHeight/video.videoWidth);
          canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
          const jpeg=canvas.toDataURL('image/jpeg',0.55).split(',')[1];
          const result=await (inFlight=Promise.resolve(upload({frameId:crypto.randomUUID(),capturedAt:Date.now(),jpeg})));
          if(current!==generation)return;
          if(result?.ok===false)throw Error(result.message||result.code||'上传失败');onStatus('每秒采集1帧 · 已保存');
        }catch(error){if(current===generation){stop();onStatus('采集已停止：'+error.message);}}finally{busy=false;inFlight=null;}}
        if(current===generation)timer=setTimeout(capture,1000);
      }
      onStatus('摄像头已开启');capture();
    }catch(error){stop();onStatus(error.name==='NotAllowedError'?'摄像头权限已拒绝，可以继续语音和打字':'无法开启摄像头：'+error.message);}
  }
  window.addEventListener('pagehide',stop);
  async function clear(){
    if(clearing)return;
    stop();clearing=true;
    try {
      if(inFlight)await inFlight.catch(()=>{});
      if(typeof remove!=='function')throw Error('清理服务不可用');
      const result=await remove();
      if(!result||result.ok!==true)throw Error(result?.message||result?.code||'清理失败');
      onStatus('已清理'+(result.removed||0)+'帧，可以重新采集');return result;
    }catch(error){onStatus('清理失败：'+error.message);return {ok:false};}
    finally{clearing=false;}
  }
  return {start,stop,clear};
};
