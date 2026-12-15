(function () {
  if (window.__PG_SDK_LOADED__) return;
  window.__PG_SDK_LOADED__ = true;

  let currentCoins = 0;
  const listeners = [];

  function showSdkToast(text, bg = 'rgba(15, 23, 42, 0.92)') {
    let el = document.getElementById('pg-sdk-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pg-sdk-toast';
      Object.assign(el.style, {
        position: 'fixed',
        top: '16px',
        left: '50%',
        transform: 'translateX(-50%)',
        padding: '10px 18px',
        borderRadius: '999px',
        color: '#f8fafc',
        fontWeight: '700',
        fontSize: '13px',
        zIndex: '999999',
        pointerEvents: 'none',
        border: '1px solid rgba(250, 204, 21, 0.5)',
        boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
        transition: 'opacity 0.25s',
        opacity: '0',
        fontFamily: 'system-ui, -apple-system, sans-serif'
      });
      document.body.appendChild(el);
    }
    el.style.background = bg;
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(el.__t);
    el.__t = setTimeout(() => { el.style.opacity = '0'; }, 2400);
  }

  window.PlayingCoin = {
    earn(amount, gameName) {
      window.parent.postMessage({
        type: 'EARN_COIN',
        amount: Math.abs(parseInt(amount, 10) || 0),
        game: gameName || document.title
      }, '*');
    },
    spend(amount, itemName) {
      window.parent.postMessage({
        type: 'SPEND_COIN',
        amount: Math.abs(parseInt(amount, 10) || 0),
        item: itemName || '인게임 아이템'
      }, '*');
    },
    getBalance() {
      return currentCoins;
    },
    requestSync() {
      window.parent.postMessage({ type: 'GET_COIN' }, '*');
    },
    onSync(cb) {
      if (typeof cb === 'function') listeners.push(cb);
    }
  };

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data) return;

    if (data.type === 'COIN_SYNC') {
      if (data.ok && typeof data.coins === 'number') {
        currentCoins = data.coins;
        if (data.delta > 0) showSdkToast(`🪙 +${data.delta} playing coin 획득! (보유: ${currentCoins})`);
        else if (data.delta < 0) showSdkToast(`🛒 ${data.reason || '아이템'} 구매 완료! (보유: ${currentCoins})`);
      } else if (data.ok === false) {
        showSdkToast(`⚠️ ${data.reason || 'playing coin이 부족합니다.'}`, 'rgba(153, 27, 27, 0.92)');
      }
      listeners.forEach((fn) => fn(data));
    }

    if (data.type === 'SHOP_ITEM_APPLIED') {
      showSdkToast(`✨ [${data.item}] 효과가 적용되었습니다!`);
      window.dispatchEvent(new CustomEvent('pg:item-purchased', { detail: data }));
    }
  });

  // Mobile Virtual Gamepad (dispatches real keyboard events for keyboard-only games)
  function dispatchKey(type, code, key) {
    const evt = new KeyboardEvent(type, { code, key, bubbles: true, cancelable: true });
    window.dispatchEvent(evt);
    document.dispatchEvent(evt);
  }

  function createMobileGamepad() {
    const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    const toggleBtn = document.createElement('button');
    toggleBtn.id = 'pg-pad-toggle';
    toggleBtn.textContent = '🎮';
    toggleBtn.title = '모바일 가상 패드 켜기/끄기';
    Object.assign(toggleBtn.style, {
      position: 'fixed',
      bottom: '12px',
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: '99999',
      width: '40px',
      height: '40px',
      borderRadius: '999px',
      border: '1px solid rgba(255,255,255,0.25)',
      background: 'rgba(15,23,42,0.75)',
      color: '#fff',
      fontSize: '18px',
      cursor: 'pointer',
      display: isTouch ? 'flex' : 'none',
      alignItems: 'center',
      justifyContent: 'center'
    });

    const pad = document.createElement('div');
    pad.id = 'pg-mobile-pad';
    Object.assign(pad.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '99998',
      display: isTouch ? 'block' : 'none'
    });

    function makeBtn(label, code, key, styleObj) {
      const b = document.createElement('button');
      b.textContent = label;
      Object.assign(b.style, {
        position: 'fixed',
        width: '50px',
        height: '50px',
        borderRadius: '14px',
        border: '1px solid rgba(255,255,255,0.28)',
        background: 'rgba(15, 23, 42, 0.62)',
        color: '#f8fafc',
        fontWeight: '800',
        fontSize: '16px',
        pointerEvents: 'auto',
        touchAction: 'none',
        userSelect: 'none',
        backdropFilter: 'blur(4px)',
        ...styleObj
      });
      const down = (e) => { e.preventDefault(); b.style.background = 'rgba(56, 189, 248, 0.75)'; dispatchKey('keydown', code, key); };
      const up = (e) => { e.preventDefault(); b.style.background = 'rgba(15, 23, 42, 0.62)'; dispatchKey('keyup', code, key); };
      b.addEventListener('touchstart', down, { passive: false });
      b.addEventListener('touchend', up, { passive: false });
      b.addEventListener('touchcancel', up, { passive: false });
      b.addEventListener('mousedown', down);
      b.addEventListener('mouseup', up);
      b.addEventListener('mouseleave', up);
      return b;
    }

    // D-Pad (Left Bottom)
    pad.appendChild(makeBtn('▲', 'ArrowUp', 'ArrowUp', { left: '70px', bottom: '126px' }));
    pad.appendChild(makeBtn('▼', 'ArrowDown', 'ArrowDown', { left: '70px', bottom: '18px' }));
    pad.appendChild(makeBtn('◀', 'ArrowLeft', 'ArrowLeft', { left: '16px', bottom: '72px' }));
    pad.appendChild(makeBtn('▶', 'ArrowRight', 'ArrowRight', { left: '124px', bottom: '72px' }));

    // Action Buttons (Right Bottom)
    pad.appendChild(makeBtn('SPACE', 'Space', ' ', { right: '18px', bottom: '20px', width: '76px', fontSize: '12px' }));
    pad.appendChild(makeBtn('ENTER', 'Enter', 'Enter', { right: '102px', bottom: '20px', width: '68px', fontSize: '12px' }));
    pad.appendChild(makeBtn('E', 'KeyE', 'e', { right: '18px', bottom: '80px' }));
    pad.appendChild(makeBtn('F', 'KeyF', 'f', { right: '76px', bottom: '80px' }));

    toggleBtn.addEventListener('click', () => {
      pad.style.display = pad.style.display === 'none' ? 'block' : 'none';
    });

    document.body.appendChild(pad);
    document.body.appendChild(toggleBtn);
  }

  window.addEventListener('DOMContentLoaded', () => {
    window.PlayingCoin.requestSync();
    createMobileGamepad();
  });
})();
