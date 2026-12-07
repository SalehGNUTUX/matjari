package com.matjari.pos;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import com.matjari.pos.hub.MatjariHubPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // v2.9.9: المزامنة الأصلية (أندرويد كمركز، بلوتوث، اتصالات الشبكة المحلية)
        registerPlugin(MatjariHubPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
