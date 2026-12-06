package pt.atlaslab.launcher;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

public final class AtlasActivity extends Activity {
    private static final Uri PORTFOLIO = Uri.parse("https://atlaslab-b84n.onrender.com/portfolio");

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, PORTFOLIO));
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "É preciso um navegador para abrir o Atlas.", Toast.LENGTH_LONG).show();
        }
        finish();
    }
}
