//@ts-nocheck
import { connect } from "react-redux";
import { doGetNewAddress, doUpdateBalance } from "redux/actions/wallet";
import WalletSetup from "./view";

// When a wallet has just been made, fetch its receive address so the page fills in.
const perform = (dispatch: Dispatch) => ({
  onWalletReady: () => {
    dispatch(doGetNewAddress());
    // Refresh the balance so Your Wallet can leave its loading state.
    dispatch(doUpdateBalance());
  },
});

export default connect(null, perform)(WalletSetup);
