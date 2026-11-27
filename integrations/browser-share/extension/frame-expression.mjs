// The only values allowed across the private visual-feedback port are names
// of local poses. Never pass the input value, key, composition or reply.
export function createFrameExpression(publish,{later=setTimeout,cancel=clearTimeout}={}) {
  let typing=false, feedback='idle', shown='idle', typingTimer, feedbackTimer;
  function paint() {
    const next=typing?'smile':feedback;
    if (next!==shown) {shown=next;publish(next);}
  }
  function stopTyping() {cancel(typingTimer);typing=false;paint();}
  function idle() {
    cancel(typingTimer);cancel(feedbackTimer);
    typing=false;feedback='idle';paint();
  }
  return {
    edit(composing=false) {
      cancel(typingTimer);typing=true;paint();
      typingTimer=later(stopTyping,composing?8000:1500);
    },
    stopTyping,idle,
    result(face) {
      if (face!=='wry' && face!=='delight') return;
      cancel(feedbackTimer);feedback=face;paint();
      feedbackTimer=later(()=>{feedback='idle';paint();},1900);
    },
    current:()=>shown,
  };
}
